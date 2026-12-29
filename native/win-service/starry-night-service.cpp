// starry-night-service.cpp
// 繁星（Starry Night）Windows 系统服务与安全桌面（Winlogon / UAC / 无头高帧率）代理。
// 对标 ToDesk 服务架构：
//   - Per-Monitor DPI Awareness V2：125%/150%/200% 缩放下精准物理像素抓屏与鼠标坐标映射；
//   - 独立桌面感知输入线程：桌面在 Default / Winlogon / UAC 间切换时自动重建干净输入线程，彻底消除 ERROR_BUSY 导致锁屏键鼠失灵；
//   - Session 0 LocalSystem 原生 SendSAS(FALSE)：支持远程发送真 Ctrl+Alt+Del 安全注意序列；
//   - DXGI Desktop Duplication（优先，1–3ms 硬件抓屏）+ 可复用 GDI 极速回退（锁屏/UAC/无头显卡）；
//   - PPDR 脏矩形增量帧协议：仅传输变化区域 RGBA，锁屏打字/移鼠标带宽降低 100 倍+，支持 1080p/2K 原生清晰度 30–60fps 超低延迟；
//   - 服务自愈配置（失败自动重启）+ 带引号路径注册 + 覆盖安装平滑更新。
//
// 编译（GitHub Actions windows-latest MSVC）：
//   cl /O2 /EHsc /utf-8 /DUNICODE /D_UNICODE /DNOMINMAX /MT native\win-service\starry-night-service.cpp user32.lib gdi32.lib advapi32.lib wtsapi32.lib d3d11.lib dxgi.lib /Fe:native\win-service\starry-night-service.exe
//
// 运行模式：
//   (无参数)      Windows 服务模式（Session 0，LocalSystem），监听控制管道 \\.\pipe\starry-night-helper-v1
//   --agent       安全桌面代理（在活动控制台会话中由服务拉起），挂接当前输入桌面并抓屏/注入输入
//   --install     安装/更新并启动 StarryNightService（含 SAS 策略与失败自启）
//   --uninstall   停止并卸载 StarryNightService
//   --status      查询服务状态

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include <windows.h>
#include <mmsystem.h>
#include <wtsapi32.h>
#include <sddl.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <climits>
#include <string>
#include <vector>
#include <deque>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <atomic>
#include <algorithm>
#include <chrono>

static const wchar_t* kServiceName = L"StarryNightService";
static const wchar_t* kServiceDisplay = L"繁星 服务（锁屏、UAC 与高帧率抓屏支持）";
static const wchar_t* kServiceDesc = L"提供繁星（Starry Night）在 Windows 锁屏界面、UAC 提权窗口及无显示器环境下的画面采集与键鼠穿透能力。";
static const wchar_t* kCtrlPipe = L"\\\\.\\pipe\\starry-night-helper-v1";
static const wchar_t* kFramePipe = L"\\\\.\\pipe\\starry-night-frame-v1";
static const wchar_t* kAgentPipe = L"\\\\.\\pipe\\starry-night-agent-v1";

static SERVICE_STATUS g_svcStatus = {};
static SERVICE_STATUS_HANDLE g_svcHandle = nullptr;
static std::atomic<bool> g_running(true);
static HANDLE g_stopEvent = nullptr;

// 开启 Per-Monitor DPI Awareness V2，避免 125%/150%/200% 缩放导致抓屏模糊与鼠标偏移
static void EnableDpiAwareness() {
    HMODULE hUser32 = GetModuleHandleW(L"user32.dll");
    if (hUser32) {
        typedef BOOL (WINAPI *SetProcessDpiAwarenessContextFn)(HANDLE);
        auto fn = reinterpret_cast<SetProcessDpiAwarenessContextFn>(
            GetProcAddress(hUser32, "SetProcessDpiAwarenessContext"));
        // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == (HANDLE)-4
        if (fn && fn(reinterpret_cast<HANDLE>((intptr_t)-4))) {
            return;
        }
    }
    SetProcessDPIAware();
}

// 允许 LocalSystem / Administrators 完全控制，Authenticated Users 读写管道
static bool CreatePipeSecurity(SECURITY_ATTRIBUTES* sa, PSECURITY_DESCRIPTOR* outSd) {
    if (!sa || !outSd) return false;
    *outSd = nullptr;
    const wchar_t* sddl = L"D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;AU)";
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, outSd, nullptr)) {
        return false;
    }
    sa->nLength = sizeof(SECURITY_ATTRIBUTES);
    sa->lpSecurityDescriptor = *outSd;
    sa->bInheritHandle = FALSE;
    return true;
}

static std::string JsonGetString(const std::string& json, const char* key) {
    std::string pat = std::string("\"") + key + "\"";
    size_t pos = json.find(pat);
    if (pos == std::string::npos) return "";
    pos = json.find(':', pos + pat.size());
    if (pos == std::string::npos) return "";
    pos = json.find('"', pos + 1);
    if (pos == std::string::npos) return "";
    size_t end = json.find('"', pos + 1);
    if (end == std::string::npos) return "";
    return json.substr(pos + 1, end - pos - 1);
}

static double JsonGetNumber(const std::string& json, const char* key, double defVal) {
    std::string pat = std::string("\"") + key + "\"";
    size_t pos = json.find(pat);
    if (pos == std::string::npos) return defVal;
    pos = json.find(':', pos + pat.size());
    if (pos == std::string::npos) return defVal;
    pos++;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
    char* endPtr = nullptr;
    double v = std::strtod(json.c_str() + pos, &endPtr);
    if (endPtr == json.c_str() + pos) return defVal;
    return v;
}

static bool JsonGetBool(const std::string& json, const char* key, bool defVal) {
    std::string pat = std::string("\"") + key + "\"";
    size_t pos = json.find(pat);
    if (pos == std::string::npos) return defVal;
    pos = json.find(':', pos + pat.size());
    if (pos == std::string::npos) return defVal;
    pos++;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) pos++;
    if (json.compare(pos, 4, "true") == 0) return true;
    if (json.compare(pos, 5, "false") == 0) return false;
    return defVal;
}

static std::string WideToUtf8(const std::wstring& w) {
    if (w.empty()) return "";
    int len = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string out(len, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), &out[0], len, nullptr, nullptr);
    return out;
}

class PipeLineReader {
public:
    void Reset() {
        buf_.clear();
        pos_ = 0;
    }

    bool ReadLine(HANDLE h, std::string& out) {
        out.clear();
        for (;;) {
            size_t nl = buf_.find('\n', pos_);
            if (nl != std::string::npos) {
                size_t len = nl - pos_;
                if (len > 0 && buf_[nl - 1] == '\r') len--;
                out.assign(buf_.data() + pos_, len);
                pos_ = nl + 1;
                if (pos_ >= buf_.size()) {
                    buf_.clear();
                    pos_ = 0;
                } else if (pos_ > 4096) {
                    buf_.erase(0, pos_);
                    pos_ = 0;
                }
                return true;
            }
            if (buf_.size() - pos_ > 65536) {
                Reset();
                return false;
            }
            char tmp[4096];
            DWORD read = 0;
            if (!ReadFile(h, tmp, sizeof(tmp), &read, nullptr) || read == 0) {
                if (pos_ < buf_.size()) {
                    size_t len = buf_.size() - pos_;
                    if (len > 0 && buf_.back() == '\r') len--;
                    out.assign(buf_.data() + pos_, len);
                    Reset();
                    return !out.empty();
                }
                Reset();
                return false;
            }
            buf_.append(tmp, read);
        }
    }

private:
    std::string buf_;
    size_t pos_ = 0;
};

static bool WriteAll(HANDLE h, const void* data, DWORD len) {
    const uint8_t* p = static_cast<const uint8_t*>(data);
    DWORD sent = 0;
    while (sent < len) {
        DWORD written = 0;
        if (!WriteFile(h, p + sent, len - sent, &written, nullptr) || written == 0) {
            return false;
        }
        sent += written;
    }
    return true;
}

static bool WriteLine(HANDLE h, const std::string& line) {
    std::string s = line + "\n";
    return WriteAll(h, s.data(), (DWORD)s.size());
}

static bool IsSecureDesktopName(const std::string& name) {
    if (name.empty()) return false;
    std::string lower = name;
    for (char& c : lower) {
        if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    }
    return lower == "winlogon" || lower == "screen-saver" || lower == "screensaver";
}

// 获取当前活动输入桌面名称（Default / Winlogon / Screen-saver / ...）
static std::string QueryInputDesktopName() {
    HDESK hDesk = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
    if (!hDesk) return "";
    wchar_t name[128] = {};
    DWORD needed = 0;
    std::string result;
    if (GetUserObjectInformationW(hDesk, UOI_NAME, name, sizeof(name), &needed)) {
        result = WideToUtf8(name);
    }
    CloseDesktop(hDesk);
    return result;
}

static HDESK OpenCurrentInputDesktopForControl() {
    DWORD flags = DESKTOP_READOBJECTS | DESKTOP_CREATEWINDOW | DESKTOP_CREATEMENU |
                  DESKTOP_HOOKCONTROL | DESKTOP_JOURNALRECORD | DESKTOP_JOURNALPLAYBACK |
                  DESKTOP_ENUMERATE | DESKTOP_WRITEOBJECTS | DESKTOP_SWITCHDESKTOP |
                  GENERIC_READ | GENERIC_WRITE;
    HDESK hDesk = OpenInputDesktop(0, FALSE, flags);
    if (!hDesk) hDesk = OpenInputDesktop(0, FALSE, GENERIC_ALL);
    if (!hDesk) hDesk = OpenInputDesktop(0, FALSE, MAXIMUM_ALLOWED);
    return hDesk;
}

// -----------------------------------------------------------------------------
// 安全注意序列（Ctrl+Alt+Del）：由 Session 0 LocalSystem 服务直接调用 sas.dll!SendSAS
// -----------------------------------------------------------------------------
static void EnsureSoftwareSasPolicy() {
    HKEY hKey = nullptr;
    if (RegCreateKeyExW(
            HKEY_LOCAL_MACHINE,
            L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System",
            0, nullptr, 0, KEY_READ | KEY_SET_VALUE, nullptr, &hKey, nullptr) == ERROR_SUCCESS) {
        DWORD val = 0;
        DWORD sz = sizeof(val);
        DWORD type = 0;
        if (RegQueryValueExW(hKey, L"SoftwareSASGeneration", nullptr, &type,
                reinterpret_cast<LPBYTE>(&val), &sz) != ERROR_SUCCESS || (val & 1) == 0) {
            val |= 3; // 允许系统服务与辅助功能发送软件 SAS
            RegSetValueExW(hKey, L"SoftwareSASGeneration", 0, REG_DWORD,
                reinterpret_cast<const BYTE*>(&val), sizeof(val));
        }
        RegCloseKey(hKey);
    }
}

static bool TriggerSendSas() {
    EnsureSoftwareSasPolicy();
    HMODULE hSas = LoadLibraryW(L"sas.dll");
    if (!hSas) return false;
    typedef VOID (WINAPI *SendSASFn)(BOOL AsUser);
    auto fn = reinterpret_cast<SendSASFn>(GetProcAddress(hSas, "SendSAS"));
    if (!fn) {
        FreeLibrary(hSas);
        return false;
    }
    fn(FALSE);
    FreeLibrary(hSas);
    return true;
}

// -----------------------------------------------------------------------------
// 共享抓屏配置与帧管道状态
// -----------------------------------------------------------------------------
struct CaptureCfg {
    std::atomic<bool> active{false};
    std::atomic<int> x{0};
    std::atomic<int> y{0};
    std::atomic<int> w{0};
    std::atomic<int> h{0};
    std::atomic<int> maxW{1920}; // 0 表示原画不缩放
    std::atomic<int> fps{60};
    std::atomic<bool> drawCursor{true}; // false 时不在画面内合成光标，配合控制端 0ms 本机指针实现零重影
};

static CaptureCfg g_cap;
static std::mutex g_framePipeMu;
static HANDLE g_framePipe = INVALID_HANDLE_VALUE;
static std::atomic<uint64_t> g_framePipeGen{0};

// -----------------------------------------------------------------------------
// 独立桌面感知输入执行器：
//   当输入桌面在 Default ↔ Winlogon ↔ Screen-saver 间切换时，销毁旧线程并拉起全新干净线程
//   先 SetThreadDesktop 再执行 SendInput，100% 避免 Win32 SetThreadDesktop ERROR_BUSY (170)！
//   同时在队列内合并连续的鼠标移动（mm），确保 60Hz 移动零积压、零延迟。
// -----------------------------------------------------------------------------
struct InputTask {
    std::string type; // mm, md, mu, wh, kd, ku, wake
    int btn = 0;
    double x = 0.0;
    double y = 0.0;
    bool hasPos = false;
    int px = 0;
    int py = 0;
    bool hasPhysPos = false;
    int dx = 0;
    int dy = 0;
    WORD vk = 0;
};

static bool IsExtendedVk(WORD vk) {
    switch (vk) {
        case VK_INSERT: case VK_DELETE: case VK_HOME: case VK_END:
        case VK_PRIOR: case VK_NEXT: case VK_LEFT: case VK_RIGHT:
        case VK_UP: case VK_DOWN: case VK_RCONTROL: case VK_RMENU:
        case VK_DIVIDE: case VK_NUMLOCK: case VK_LWIN: case VK_RWIN:
        case VK_APPS: case VK_SNAPSHOT:
            return true;
        default:
            return false;
    }
}

static void ExecuteMouseInput(const InputTask& task) {
    int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
    int vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (vw <= 0) vw = GetSystemMetrics(SM_CXSCREEN);
    if (vh <= 0) vh = GetSystemMetrics(SM_CYSCREEN);

    auto moveToPhys = [&](int px, int py) {
        INPUT inp = {};
        inp.type = INPUT_MOUSE;
        inp.mi.dx = (LONG)(((double)(px - vx) + 0.5) * 65535.0 / std::max(1, vw - 1));
        inp.mi.dy = (LONG)(((double)(py - vy) + 0.5) * 65535.0 / std::max(1, vh - 1));
        inp.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        SendInput(1, &inp, sizeof(INPUT));
    };

    auto moveToNormalized = [&](double nx, double ny) {
        int capX = g_cap.x.load();
        int capY = g_cap.y.load();
        int capW = g_cap.w.load();
        int capH = g_cap.h.load();
        int targetX = (capW > 0 && capH > 0) ? capX : 0;
        int targetY = (capW > 0 && capH > 0) ? capY : 0;
        int targetW = (capW > 0 && capH > 0) ? capW : GetSystemMetrics(SM_CXSCREEN);
        int targetH = (capW > 0 && capH > 0) ? capH : GetSystemMetrics(SM_CYSCREEN);
        if (targetW <= 0) targetW = vw;
        if (targetH <= 0) targetH = vh;
        int px = targetX + std::max(0, std::min(targetW - 1, (int)(nx * targetW)));
        int py = targetY + std::max(0, std::min(targetH - 1, (int)(ny * targetH)));
        moveToPhys(px, py);
    };

    if (task.type == "mm") {
        if (task.hasPhysPos) moveToPhys(task.px, task.py);
        else moveToNormalized(task.x, task.y);
    } else if (task.type == "md" || task.type == "mu") {
        if (task.hasPhysPos) {
            moveToPhys(task.px, task.py);
        } else if (task.hasPos) {
            moveToNormalized(task.x, task.y);
        }
        INPUT inp = {};
        inp.type = INPUT_MOUSE;
        bool down = (task.type == "md");
        if (task.btn == 0) inp.mi.dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
        else if (task.btn == 1) inp.mi.dwFlags = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
        else if (task.btn == 2) inp.mi.dwFlags = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
        else return;
        SendInput(1, &inp, sizeof(INPUT));
    } else if (task.type == "wh") {
        if (task.dy != 0) {
            INPUT inp = {};
            inp.type = INPUT_MOUSE;
            inp.mi.dwFlags = MOUSEEVENTF_WHEEL;
            // Web deltaY 向下为正，Windows MOUSEEVENTF_WHEEL 向下为负
            inp.mi.mouseData = (DWORD)(-task.dy);
            SendInput(1, &inp, sizeof(INPUT));
        }
        if (task.dx != 0) {
            INPUT inp = {};
            inp.type = INPUT_MOUSE;
            inp.mi.dwFlags = MOUSEEVENTF_HWHEEL;
            inp.mi.mouseData = (DWORD)(task.dx);
            SendInput(1, &inp, sizeof(INPUT));
        }
    } else if (task.type == "wake") {
        SetThreadExecutionState(ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
        INPUT inps[2] = {};
        inps[0].type = INPUT_MOUSE;
        inps[0].mi.dx = 1;
        inps[0].mi.dy = 0;
        inps[0].mi.dwFlags = MOUSEEVENTF_MOVE;
        inps[1].type = INPUT_MOUSE;
        inps[1].mi.dx = -1;
        inps[1].mi.dy = 0;
        inps[1].mi.dwFlags = MOUSEEVENTF_MOVE;
        SendInput(2, inps, sizeof(INPUT));
    }
}

static void ExecuteKeyInput(bool down, WORD vk) {
    if (vk == 0) return;
    INPUT inp = {};
    inp.type = INPUT_KEYBOARD;
    inp.ki.wVk = vk;
    inp.ki.wScan = (WORD)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
    inp.ki.dwFlags = (down ? 0 : KEYEVENTF_KEYUP) | (IsExtendedVk(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
    SendInput(1, &inp, sizeof(INPUT));
}

class DesktopInputExecutor {
public:
    DesktopInputExecutor() = default;
    ~DesktopInputExecutor() { Stop(); }

    void Start() {
        std::lock_guard<std::mutex> lk(mu_);
        stopAll_ = false;
        StartWorkerLocked();
    }

    void Stop() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            stopAll_ = true;
            workerStop_ = true;
        }
        cv_.notify_all();
        if (worker_.joinable()) worker_.join();
    }

    void Enqueue(const InputTask& task) {
        // 节流 OpenInputDesktop 检查（250Hz 鼠标移动每 250ms 检查一次，点击/按键 80ms），避免每帧内核调用阻塞管道
        DWORD now = GetTickCount();
        DWORD checkGap = (task.type == "mm") ? 250u : 80u;
        std::string curDesk;
        bool needSwitch = false;
        if (lastDeskCheckTick_ == 0 || (now - lastDeskCheckTick_) >= checkGap) {
            curDesk = QueryInputDesktopName();
            lastDeskCheckTick_ = now;
        }
        {
            std::lock_guard<std::mutex> lk(mu_);
            if (stopAll_) return;
            if (!curDesk.empty() && curDesk != workerDesk_) {
                needSwitch = true;
            }
            // 队列中连续鼠标移动自动合并，避免积压延迟
            if (task.type == "mm" && !queue_.empty() && queue_.back().type == "mm") {
                queue_.back() = task;
            } else {
                if (queue_.size() > 512) queue_.pop_front();
                queue_.push_back(task);
            }
        }
        if (needSwitch) {
            RecreateWorker();
        } else {
            cv_.notify_one();
        }
    }

private:
    void RecreateWorker() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            workerStop_ = true;
        }
        cv_.notify_all();
        if (worker_.joinable()) worker_.join();
        std::lock_guard<std::mutex> lk(mu_);
        if (!stopAll_) {
            StartWorkerLocked();
        }
    }

    void StartWorkerLocked() {
        workerStop_ = false;
        workerDesk_ = QueryInputDesktopName();
        worker_ = std::thread([this]() { WorkerLoop(); });
    }

    void WorkerLoop() {
        HDESK hDesk = OpenCurrentInputDesktopForControl();
        if (hDesk) {
            if (SetThreadDesktop(hDesk)) {
                wchar_t name[128] = {};
                DWORD needed = 0;
                if (GetUserObjectInformationW(hDesk, UOI_NAME, name, sizeof(name), &needed)) {
                    std::lock_guard<std::mutex> lk(mu_);
                    workerDesk_ = WideToUtf8(name);
                }
            } else {
                CloseDesktop(hDesk);
                hDesk = nullptr;
                std::lock_guard<std::mutex> lk(mu_);
                workerDesk_.clear();
            }
        } else {
            std::lock_guard<std::mutex> lk(mu_);
            workerDesk_.clear();
        }

        DWORD lastWakeTick = 0;
        for (;;) {
            InputTask task;
            {
                std::unique_lock<std::mutex> lk(mu_);
                cv_.wait(lk, [&]() { return workerStop_ || stopAll_ || !queue_.empty(); });
                if (workerStop_ || stopAll_) break;
                task = std::move(queue_.front());
                queue_.pop_front();
            }

            // 收到键鼠操作时防止屏幕熄屏（每 5 秒刷新一次）
            DWORD now = GetTickCount();
            if (now - lastWakeTick >= 5000) {
                SetThreadExecutionState(ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
                lastWakeTick = now;
            }

            if (task.type == "kd" || task.type == "ku") {
                ExecuteKeyInput(task.type == "kd", task.vk);
            } else {
                ExecuteMouseInput(task);
            }
        }

        if (hDesk) CloseDesktop(hDesk);
    }

    std::mutex mu_;
    std::condition_variable cv_;
    std::deque<InputTask> queue_;
    std::thread worker_;
    std::string workerDesk_;
    DWORD lastDeskCheckTick_ = 0;
    bool workerStop_ = false;
    bool stopAll_ = false;
};

static DesktopInputExecutor g_inputExec;

// -----------------------------------------------------------------------------
// 原生 Win32 桌面感知光标读取器（零 PowerShell，毫秒级返回物理坐标与光标形状）
// -----------------------------------------------------------------------------
struct CursorSnapshot {
    bool ok = false;
    int x = 0;
    int y = 0;
    const char* shape = "arrow";
};

class DesktopCursorReader {
public:
    DesktopCursorReader() = default;
    ~DesktopCursorReader() { Stop(); }

    void Stop() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            stopAll_ = true;
            workerStop_ = true;
            reqId_++;
        }
        cv_.notify_all();
        doneCv_.notify_all();
        if (worker_.joinable()) worker_.join();
    }

    CursorSnapshot Query() {
        std::lock_guard<std::mutex> qlk(queryMu_);
        DWORD now = GetTickCount();
        std::string curDesk;
        bool needRecreate = false;
        {
            std::lock_guard<std::mutex> lk(mu_);
            if (stopAll_) return CursorSnapshot{};
            if (!started_) {
                needRecreate = true;
            }
        }
        if (!needRecreate && (lastDeskCheckTick_ == 0 || (now - lastDeskCheckTick_) >= 350)) {
            curDesk = QueryInputDesktopName();
            lastDeskCheckTick_ = now;
            std::lock_guard<std::mutex> lk(mu_);
            if (!curDesk.empty() && curDesk != workerDesk_) {
                needRecreate = true;
            }
        }
        if (needRecreate) {
            RecreateWorker();
            lastDeskCheckTick_ = now;
        }
        uint64_t myReq = 0;
        {
            std::lock_guard<std::mutex> lk(mu_);
            if (stopAll_ || !started_) return CursorSnapshot{};
            myReq = ++reqId_;
        }
        cv_.notify_one();
        std::unique_lock<std::mutex> lk(mu_);
        bool ok = doneCv_.wait_for(lk, std::chrono::milliseconds(150), [&]() {
            return stopAll_ || workerStop_ || doneId_ >= myReq;
        });
        if (!ok || stopAll_) return CursorSnapshot{};
        return last_;
    }

private:
    void RecreateWorker() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            workerStop_ = true;
        }
        cv_.notify_all();
        doneCv_.notify_all();
        if (worker_.joinable()) worker_.join();
        std::lock_guard<std::mutex> lk(mu_);
        if (stopAll_) return;
        workerStop_ = false;
        started_ = true;
        workerDesk_ = QueryInputDesktopName();
        worker_ = std::thread([this]() { WorkerLoop(); });
    }

    static const char* MatchCursorHandle(HCURSOR hCur, HCURSOR handles[14]) {
        static const char* const kNames[14] = {
            "arrow", "text", "wait", "crosshair", "arrow",
            "nwse-resize", "nesw-resize", "ew-resize", "ns-resize",
            "move", "not-allowed", "hand", "progress", "help"
        };
        for (int i = 0; i < 14; i++) {
            if (handles[i] && handles[i] == hCur) return kNames[i];
        }
        return "arrow";
    }

    static void LoadSystemCursors(HCURSOR handles[14]) {
        static const WORD kIds[14] = {
            32512, 32513, 32514, 32515, 32516,
            32642, 32643, 32644, 32645, 32646,
            32648, 32649, 32650, 32651
        };
        for (int i = 0; i < 14; i++) {
            handles[i] = LoadCursorW(nullptr, MAKEINTRESOURCEW(kIds[i]));
        }
    }

    void WorkerLoop() {
        HDESK hDesk = OpenCurrentInputDesktopForControl();
        if (hDesk) {
            if (SetThreadDesktop(hDesk)) {
                wchar_t name[128] = {};
                DWORD needed = 0;
                if (GetUserObjectInformationW(hDesk, UOI_NAME, name, sizeof(name), &needed)) {
                    std::lock_guard<std::mutex> lk(mu_);
                    workerDesk_ = WideToUtf8(name);
                }
            } else {
                CloseDesktop(hDesk);
                hDesk = nullptr;
                std::lock_guard<std::mutex> lk(mu_);
                workerDesk_.clear();
            }
        } else {
            std::lock_guard<std::mutex> lk(mu_);
            workerDesk_.clear();
        }

        HCURSOR handles[14] = {};
        DWORD lastLoadTick = 0;
        uint64_t seenReq = 0;

        for (;;) {
            uint64_t targetReq = 0;
            {
                std::unique_lock<std::mutex> lk(mu_);
                cv_.wait(lk, [&]() { return workerStop_ || stopAll_ || reqId_ > seenReq; });
                if (workerStop_ || stopAll_) break;
                targetReq = reqId_;
            }

            DWORD now = GetTickCount();
            if (lastLoadTick == 0 || (now - lastLoadTick) >= 3000) {
                LoadSystemCursors(handles);
                lastLoadTick = now;
            }

            CursorSnapshot snap;
            CURSORINFO ci = {};
            ci.cbSize = sizeof(ci);
            if (GetCursorInfo(&ci)) {
                snap.ok = true;
                snap.x = (int)ci.ptScreenPos.x;
                snap.y = (int)ci.ptScreenPos.y;
                if ((ci.flags & CURSOR_SHOWING) == 0) {
                    snap.shape = "none";
                } else {
                    snap.shape = MatchCursorHandle(ci.hCursor, handles);
                }
            }

            {
                std::lock_guard<std::mutex> lk(mu_);
                last_ = snap;
                doneId_ = targetReq;
                seenReq = targetReq;
            }
            doneCv_.notify_all();
        }

        if (hDesk) CloseDesktop(hDesk);
    }

    std::mutex queryMu_;
    std::mutex mu_;
    std::condition_variable cv_;
    std::condition_variable doneCv_;
    std::thread worker_;
    std::string workerDesk_;
    DWORD lastDeskCheckTick_ = 0;
    CursorSnapshot last_;
    uint64_t reqId_ = 0;
    uint64_t doneId_ = 0;
    bool started_ = false;
    bool workerStop_ = false;
    bool stopAll_ = false;
};

static DesktopCursorReader g_cursorReader;

// -----------------------------------------------------------------------------
// 高性能抓屏引擎：DXGI Desktop Duplication（常规桌面优先）+ 可复用 GDI（锁屏/UAC/无头回退）
// 输出 PPDR 脏矩形增量帧（32 字节头 + 仅变化区域 RGBA），极大降低管道和 IPC 延迟。
// -----------------------------------------------------------------------------
static void CalcOutSize(int srcW, int srcH, int maxW, int& outW, int& outH) {
    if (maxW > 0 && srcW > maxW) {
        outW = maxW & ~1;
        outH = std::max(2, (int)((double)srcH * outW / srcW) & ~1);
    } else {
        outW = std::max(2, srcW & ~1);
        outH = std::max(2, srcH & ~1);
    }
}

// 把系统硬件指针合成到 RGBA 缓冲（用于 DXGI 抓屏后可能不含硬件指针的情况）
static void DrawCursorOnRgba(
    uint8_t* rgba, int outW, int outH, int capX, int capY, int srcW, int srcH) {
    CURSORINFO ci = {};
    ci.cbSize = sizeof(ci);
    if (!GetCursorInfo(&ci) || !(ci.flags & CURSOR_SHOWING) || !ci.hCursor) return;

    ICONINFO ii = {};
    if (!GetIconInfo(ci.hCursor, &ii)) return;
    int hotX = (int)ii.xHotspot;
    int hotY = (int)ii.yHotspot;
    if (ii.hbmMask) DeleteObject(ii.hbmMask);
    if (ii.hbmColor) DeleteObject(ii.hbmColor);

    int cx = (int)((double)(ci.ptScreenPos.x - capX - hotX) * outW / std::max(1, srcW));
    int cy = (int)((double)(ci.ptScreenPos.y - capY - hotY) * outH / std::max(1, srcH));
    const int kCurSize = 48;
    if (cx + kCurSize <= 0 || cy + kCurSize <= 0 || cx >= outW || cy >= outH) return;

    HDC hScreen = GetDC(nullptr);
    if (!hScreen) return;
    HDC hMem = CreateCompatibleDC(hScreen);
    BITMAPINFO bmi = {};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = kCurSize;
    bmi.bmiHeader.biHeight = -kCurSize;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    HBITMAP hBmp = hMem ? CreateDIBSection(hScreen, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0) : nullptr;
    if (hMem && hBmp && bits) {
        HGDIOBJ oldObj = SelectObject(hMem, hBmp);
        // 先把背景像素拷入小位图，再 DrawIconEx（正确支持反色 I 形光标与半透明阴影）
        uint8_t* dst = static_cast<uint8_t*>(bits);
        for (int y = 0; y < kCurSize; y++) {
            int sy = cy + y;
            if (sy < 0 || sy >= outH) continue;
            for (int x = 0; x < kCurSize; x++) {
                int sx = cx + x;
                if (sx < 0 || sx >= outW) continue;
                size_t si = ((size_t)sy * outW + sx) * 4;
                size_t di = ((size_t)y * kCurSize + x) * 4;
                dst[di + 0] = rgba[si + 2]; // B
                dst[di + 1] = rgba[si + 1]; // G
                dst[di + 2] = rgba[si + 0]; // R
                dst[di + 3] = 255;
            }
        }
        DrawIconEx(hMem, 0, 0, ci.hCursor, 0, 0, 0, nullptr, DI_NORMAL);
        for (int y = 0; y < kCurSize; y++) {
            int sy = cy + y;
            if (sy < 0 || sy >= outH) continue;
            for (int x = 0; x < kCurSize; x++) {
                int sx = cx + x;
                if (sx < 0 || sx >= outW) continue;
                size_t si = ((size_t)sy * outW + sx) * 4;
                size_t di = ((size_t)y * kCurSize + x) * 4;
                rgba[si + 0] = dst[di + 2];
                rgba[si + 1] = dst[di + 1];
                rgba[si + 2] = dst[di + 0];
                rgba[si + 3] = 255;
            }
        }
        SelectObject(hMem, oldObj);
    }
    if (hBmp) DeleteObject(hBmp);
    if (hMem) DeleteDC(hMem);
    ReleaseDC(nullptr, hScreen);
}

struct DirtyHint {
    bool valid = false;
    int x0 = 0;
    int y0 = 0;
    int x1 = 0;
    int y1 = 0;
};

// 发送脏矩形增量帧（PPDR）：若尺寸变更或客户端重连则自动发送完整帧；
// 若 DXGI 提供了硬件脏矩形提示（hint），仅扫描脏区内部行，大幅减少 CPU 比较开销并复用 tileBuf 零每帧分配。
static void SendDeltaFrame(
    const uint8_t* curRgba, int outW, int outH,
    const DirtyHint& hint,
    std::vector<uint8_t>& prevRgba, int& prevW, int& prevH,
    std::vector<uint8_t>& tileBuf,
    uint64_t& lastPipeGen, DWORD& lastSendTick) {
    uint64_t curGen = g_framePipeGen.load();
    bool forceFull = (curGen != lastPipeGen) || (prevW != outW) || (prevH != outH) ||
                     (prevRgba.size() != (size_t)outW * outH * 4);

    int rx = 0, ry = 0, rw = outW, rh = outH;
    DWORD now = GetTickCount();

    if (!forceFull) {
        int scanY0 = hint.valid ? std::max(0, hint.y0) : 0;
        int scanY1 = hint.valid ? std::min(outH, hint.y1) : outH;
        int scanX0 = hint.valid ? std::max(0, hint.x0) : 0;
        int scanX1 = hint.valid ? std::min(outW, hint.x1) : outW;
        int minX = outW, minY = outH, maxX = -1, maxY = -1;
        const size_t rowBytes = (size_t)outW * 4;
        const size_t scanBytes = (scanX1 > scanX0) ? (size_t)(scanX1 - scanX0) * 4 : 0;
        if (scanBytes > 0) {
            for (int y = scanY0; y < scanY1; y++) {
                const uint8_t* rCur = curRgba + (size_t)y * rowBytes;
                const uint8_t* rPrev = prevRgba.data() + (size_t)y * rowBytes;
                if (std::memcmp(rCur + (size_t)scanX0 * 4, rPrev + (size_t)scanX0 * 4, scanBytes) == 0) continue;
                if (y < minY) minY = y;
                maxY = y;
                const uint32_t* pCur = reinterpret_cast<const uint32_t*>(rCur);
                const uint32_t* pPrev = reinterpret_cast<const uint32_t*>(rPrev);
                int x0 = scanX0;
                while (x0 < scanX1 && pCur[x0] == pPrev[x0]) x0++;
                int x1 = scanX1 - 1;
                while (x1 > x0 && pCur[x1] == pPrev[x1]) x1--;
                if (x0 < minX) minX = x0;
                if (x1 > maxX) maxX = x1;
            }
        }
        if (maxY < minY || maxX < minX) {
            // 画面完全静止：每 2s 仅保活 1 个极小 2x2 块（避免 8MB 重复传输）
            if (now - lastSendTick < 2000) return;
            rx = 0; ry = 0; rw = std::min(2, outW); rh = std::min(2, outH);
        } else {
            rx = minX;
            ry = minY;
            rw = maxX - minX + 1;
            rh = maxY - minY + 1;
        }
    }

    const uint32_t payloadLen = (uint32_t)((size_t)rw * rh * 4);
    tileBuf.resize(payloadLen);
    if (rx == 0 && ry == 0 && rw == outW && rh == outH) {
        std::memcpy(tileBuf.data(), curRgba, payloadLen);
    } else {
        const size_t dstStride = (size_t)rw * 4;
        for (int row = 0; row < rh; row++) {
            std::memcpy(
                tileBuf.data() + (size_t)row * dstStride,
                curRgba + ((size_t)(ry + row) * outW + rx) * 4,
                dstStride);
        }
    }

    // PPDR 头（32 字节）：magic(4) + fullW(4) + fullH(4) + rx(4) + ry(4) + rw(4) + rh(4) + payloadLen(4)
    uint8_t header[32];
    std::memcpy(header, "PPDR", 4);
    uint32_t fields[7] = {
        (uint32_t)outW, (uint32_t)outH,
        (uint32_t)rx, (uint32_t)ry,
        (uint32_t)rw, (uint32_t)rh,
        payloadLen
    };
    std::memcpy(header + 4, fields, sizeof(fields));

    bool sentOk = false;
    {
        std::lock_guard<std::mutex> lk(g_framePipeMu);
        if (g_framePipe != INVALID_HANDLE_VALUE) {
            if (WriteAll(g_framePipe, header, sizeof(header)) && WriteAll(g_framePipe, tileBuf.data(), payloadLen)) {
                sentOk = true;
            } else {
                CloseHandle(g_framePipe);
                g_framePipe = INVALID_HANDLE_VALUE;
            }
        }
    }

    if (sentOk) {
        lastPipeGen = curGen;
        lastSendTick = now;
        if (forceFull) {
            prevRgba.assign(curRgba, curRgba + (size_t)outW * outH * 4);
            prevW = outW;
            prevH = outH;
        } else {
            const size_t rowCopy = (size_t)rw * 4;
            for (int row = 0; row < rh; row++) {
                size_t off = ((size_t)(ry + row) * outW + rx) * 4;
                std::memcpy(prevRgba.data() + off, curRgba + off, rowCopy);
            }
        }
    }
}

// -----------------------------------------------------------------------------
// DXGI Desktop Duplication 抓屏器（用于常规桌面，1-3ms/帧）
// -----------------------------------------------------------------------------
class DxgiCapturer {
public:
    ~DxgiCapturer() { Release(); }

    bool Init(int capX, int capY) {
        Release();
        D3D_FEATURE_LEVEL fl = D3D_FEATURE_LEVEL_11_0;
        HRESULT hr = D3D11CreateDevice(
            nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0,
            nullptr, 0, D3D11_SDK_VERSION, &device_, &fl, &context_);
        if (FAILED(hr) || !device_ || !context_) {
            Release();
            return false;
        }

        IDXGIDevice* dxgiDev = nullptr;
        hr = device_->QueryInterface(__uuidof(IDXGIDevice), reinterpret_cast<void**>(&dxgiDev));
        if (FAILED(hr) || !dxgiDev) { Release(); return false; }

        IDXGIAdapter* adapter = nullptr;
        hr = dxgiDev->GetParent(__uuidof(IDXGIAdapter), reinterpret_cast<void**>(&adapter));
        dxgiDev->Release();
        if (FAILED(hr) || !adapter) { Release(); return false; }

        // 匹配包含 (capX, capY) 的输出；找不到则用 0 号主输出
        IDXGIOutput* chosen = nullptr;
        IDXGIOutput* firstOut = nullptr;
        for (UINT i = 0; ; i++) {
            IDXGIOutput* out = nullptr;
            if (adapter->EnumOutputs(i, &out) == DXGI_ERROR_NOT_FOUND) break;
            if (!out) break;
            if (!firstOut) { firstOut = out; firstOut->AddRef(); }
            DXGI_OUTPUT_DESC desc = {};
            if (SUCCEEDED(out->GetDesc(&desc))) {
                RECT r = desc.DesktopCoordinates;
                if (capX >= r.left && capX < r.right && capY >= r.top && capY < r.bottom) {
                    chosen = out;
                    outRect_ = r;
                    break;
                }
            }
            out->Release();
        }
        adapter->Release();

        if (!chosen) {
            chosen = firstOut;
            firstOut = nullptr;
            if (chosen) {
                DXGI_OUTPUT_DESC desc = {};
                if (SUCCEEDED(chosen->GetDesc(&desc))) outRect_ = desc.DesktopCoordinates;
            }
        }
        if (firstOut) firstOut->Release();
        if (!chosen) { Release(); return false; }

        IDXGIOutput1* out1 = nullptr;
        hr = chosen->QueryInterface(__uuidof(IDXGIOutput1), reinterpret_cast<void**>(&out1));
        chosen->Release();
        if (FAILED(hr) || !out1) { Release(); return false; }

        hr = out1->DuplicateOutput(device_, &dupl_);
        out1->Release();
        if (FAILED(hr) || !dupl_) { Release(); return false; }

        srcW_ = outRect_.right - outRect_.left;
        srcH_ = outRect_.bottom - outRect_.top;
        ready_ = (srcW_ > 0 && srcH_ > 0);
        if (!ready_) Release();
        return ready_;
    }

    // 返回：1=拿到新帧，0=超时无变化，-1=设备丢失/不可用需回退 GDI
    int Capture(int maxW, bool drawCursor, bool allowPartial, std::vector<uint8_t>& outRgba, int& outW, int& outH, DirtyHint& hint) {
        hint = DirtyHint{};
        if (!ready_ || !dupl_) return -1;
        DXGI_OUTDUPL_FRAME_INFO info = {};
        IDXGIResource* res = nullptr;
        HRESULT hr = dupl_->AcquireNextFrame(8, &info, &res);
        if (hr == DXGI_ERROR_WAIT_TIMEOUT) return 0;
        if (FAILED(hr) || !res) {
            Release();
            return -1;
        }

        // 仅硬件鼠标移动、画面零像素变化且无需绘制光标时直接跳过，避免 60Hz 空跑 8.3MB GPU/CPU 拷贝！
        if (!drawCursor && info.LastPresentTime.QuadPart == 0 && info.AccumulatedFrames == 0) {
            res->Release();
            dupl_->ReleaseFrame();
            return 0;
        }

        // 读取 DXGI 硬件脏矩形元数据（必须在 ReleaseFrame 之前调用）
        bool hasPartialDirty = false;
        int dirtyX0 = 0, dirtyY0 = 0, dirtyX1 = 0, dirtyY1 = 0;
        if (allowPartial && !drawCursor && info.TotalMetadataBufferSize > 0) {
            if (metaBuf_.size() < info.TotalMetadataBufferSize) {
                metaBuf_.resize(info.TotalMetadataBufferSize);
            }
            UINT moveBytes = 0;
            HRESULT hrMove = dupl_->GetFrameMoveRects(
                (UINT)metaBuf_.size(),
                reinterpret_cast<DXGI_OUTDUPL_MOVE_RECT*>(metaBuf_.data()),
                &moveBytes);
            if (SUCCEEDED(hrMove) && moveBytes == 0) {
                UINT dirtyBytes = 0;
                HRESULT hrDirty = dupl_->GetFrameDirtyRects(
                    (UINT)metaBuf_.size(),
                    reinterpret_cast<RECT*>(metaBuf_.data()),
                    &dirtyBytes);
                UINT count = dirtyBytes / (UINT)sizeof(RECT);
                if (SUCCEEDED(hrDirty) && count > 0) {
                    const RECT* rects = reinterpret_cast<const RECT*>(metaBuf_.data());
                    int minX = INT_MAX, minY = INT_MAX, maxX = 0, maxY = 0;
                    for (UINT i = 0; i < count; i++) {
                        if (rects[i].right <= rects[i].left || rects[i].bottom <= rects[i].top) continue;
                        if (rects[i].left < minX) minX = rects[i].left;
                        if (rects[i].top < minY) minY = rects[i].top;
                        if (rects[i].right > maxX) maxX = rects[i].right;
                        if (rects[i].bottom > maxY) maxY = rects[i].bottom;
                    }
                    if (minX < maxX && minY < maxY) {
                        hasPartialDirty = true;
                        dirtyX0 = minX;
                        dirtyY0 = minY;
                        dirtyX1 = maxX;
                        dirtyY1 = maxY;
                    }
                }
            }
        }

        ID3D11Texture2D* tex = nullptr;
        hr = res->QueryInterface(__uuidof(ID3D11Texture2D), reinterpret_cast<void**>(&tex));
        res->Release();
        if (FAILED(hr) || !tex) {
            dupl_->ReleaseFrame();
            Release();
            return -1;
        }

        D3D11_TEXTURE2D_DESC desc = {};
        tex->GetDesc(&desc);
        if (!staging_ || stagingW_ != (int)desc.Width || stagingH_ != (int)desc.Height) {
            if (staging_) { staging_->Release(); staging_ = nullptr; }
            D3D11_TEXTURE2D_DESC sd = desc;
            sd.Usage = D3D11_USAGE_STAGING;
            sd.BindFlags = 0;
            sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            sd.MiscFlags = 0;
            hr = device_->CreateTexture2D(&sd, nullptr, &staging_);
            if (FAILED(hr) || !staging_) {
                tex->Release();
                dupl_->ReleaseFrame();
                Release();
                return -1;
            }
            stagingW_ = (int)desc.Width;
            stagingH_ = (int)desc.Height;
        }

        context_->CopyResource(staging_, tex);
        tex->Release();
        dupl_->ReleaseFrame();

        D3D11_MAPPED_SUBRESOURCE mapped = {};
        hr = context_->Map(staging_, 0, D3D11_MAP_READ, 0, &mapped);
        if (FAILED(hr) || !mapped.pData) {
            Release();
            return -1;
        }

        srcW_ = stagingW_;
        srcH_ = stagingH_;
        CalcOutSize(srcW_, srcH_, maxW, outW, outH);
        const size_t fullBytes = (size_t)outW * outH * 4;
        const bool partialConvert = hasPartialDirty && hasFullFrame_ && (outW == srcW_) && (outH == srcH_) && (outRgba.size() == fullBytes);
        if (!partialConvert) {
            outRgba.resize(fullBytes);
        }

        const uint8_t* srcBase = static_cast<const uint8_t*>(mapped.pData);
        if (partialConvert) {
            int cx0 = std::max(0, std::min(outW, dirtyX0));
            int cy0 = std::max(0, std::min(outH, dirtyY0));
            int cx1 = std::max(cx0, std::min(outW, dirtyX1));
            int cy1 = std::max(cy0, std::min(outH, dirtyY1));
            for (int y = cy0; y < cy1; y++) {
                const uint32_t* sRow = reinterpret_cast<const uint32_t*>(srcBase + (size_t)y * mapped.RowPitch);
                uint32_t* dRow = reinterpret_cast<uint32_t*>(outRgba.data() + (size_t)y * outW * 4);
                for (int x = cx0; x < cx1; x++) {
                    uint32_t px = sRow[x];
                    dRow[x] = ((px & 0x00FF0000u) >> 16) | (px & 0x0000FF00u) | ((px & 0x000000FFu) << 16) | 0xFF000000u;
                }
            }
            hint = DirtyHint{ true, cx0, cy0, cx1, cy1 };
        } else if (outW == srcW_ && outH == srcH_) {
            for (int y = 0; y < outH; y++) {
                const uint32_t* sRow = reinterpret_cast<const uint32_t*>(srcBase + (size_t)y * mapped.RowPitch);
                uint32_t* dRow = reinterpret_cast<uint32_t*>(outRgba.data() + (size_t)y * outW * 4);
                for (int x = 0; x < outW; x++) {
                    uint32_t px = sRow[x];
                    dRow[x] = ((px & 0x00FF0000u) >> 16) | (px & 0x0000FF00u) | ((px & 0x000000FFu) << 16) | 0xFF000000u;
                }
            }
        } else {
            // 快速缩放 + 32-bit 批量通道交换（桌面文字保持清晰边缘）
            for (int y = 0; y < outH; y++) {
                int sy = (int)((int64_t)y * srcH_ / outH);
                const uint32_t* sRow = reinterpret_cast<const uint32_t*>(srcBase + (size_t)sy * mapped.RowPitch);
                uint32_t* dRow = reinterpret_cast<uint32_t*>(outRgba.data() + (size_t)y * outW * 4);
                for (int x = 0; x < outW; x++) {
                    int sx = (int)((int64_t)x * srcW_ / outW);
                    uint32_t px = sRow[sx];
                    dRow[x] = ((px & 0x00FF0000u) >> 16) | (px & 0x0000FF00u) | ((px & 0x000000FFu) << 16) | 0xFF000000u;
                }
            }
        }
        context_->Unmap(staging_, 0);
        hasFullFrame_ = true;

        // 合成硬件鼠标指针（DXGI 复制流默认不含独立硬件指针；控制端使用 0ms 本机指针时跳过以彻底消除双指针重影）
        if (drawCursor) {
            DrawCursorOnRgba(outRgba.data(), outW, outH, outRect_.left, outRect_.top, srcW_, srcH_);
        }
        return 1;
    }

    bool IsReady() const { return ready_; }

    void Release() {
        ready_ = false;
        hasFullFrame_ = false;
        if (staging_) { staging_->Release(); staging_ = nullptr; }
        if (dupl_) { dupl_->Release(); dupl_ = nullptr; }
        if (context_) { context_->Release(); context_ = nullptr; }
        if (device_) { device_->Release(); device_ = nullptr; }
        stagingW_ = stagingH_ = 0;
    }

private:
    ID3D11Device* device_ = nullptr;
    ID3D11DeviceContext* context_ = nullptr;
    IDXGIOutputDuplication* dupl_ = nullptr;
    ID3D11Texture2D* staging_ = nullptr;
    RECT outRect_ = {};
    int srcW_ = 0;
    int srcH_ = 0;
    int stagingW_ = 0;
    int stagingH_ = 0;
    bool ready_ = false;
    bool hasFullFrame_ = false;
    std::vector<uint8_t> metaBuf_;
};

// -----------------------------------------------------------------------------
// 可复用 GDI 抓屏器（锁屏 Winlogon / UAC / 无头显卡稳定抓屏，零每帧分配）
// -----------------------------------------------------------------------------
class GdiCapturer {
public:
    ~GdiCapturer() { Release(); }

    void Release() {
        if (hMem_ && oldObj_) { SelectObject(hMem_, oldObj_); oldObj_ = nullptr; }
        if (hBmp_) { DeleteObject(hBmp_); hBmp_ = nullptr; }
        if (hMem_) { DeleteDC(hMem_); hMem_ = nullptr; }
        bits_ = nullptr;
        bufW_ = bufH_ = 0;
    }

    bool Capture(int capX, int capY, int srcW, int srcH, int outW, int outH, bool drawCursor, std::vector<uint8_t>& outRgba) {
        HDC hScreen = GetDC(nullptr);
        if (!hScreen) return false;
        if (!hMem_ || !hBmp_ || bufW_ != outW || bufH_ != outH) {
            Release();
            hMem_ = CreateCompatibleDC(hScreen);
            if (!hMem_) { ReleaseDC(nullptr, hScreen); return false; }
            BITMAPINFO bmi = {};
            bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
            bmi.bmiHeader.biWidth = outW;
            bmi.bmiHeader.biHeight = -outH;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB;
            hBmp_ = CreateDIBSection(hScreen, &bmi, DIB_RGB_COLORS, &bits_, nullptr, 0);
            if (!hBmp_ || !bits_) {
                Release();
                ReleaseDC(nullptr, hScreen);
                return false;
            }
            oldObj_ = SelectObject(hMem_, hBmp_);
            bufW_ = outW;
            bufH_ = outH;
        }

        BOOL ok = FALSE;
        if (srcW == outW && srcH == outH) {
            ok = BitBlt(hMem_, 0, 0, outW, outH, hScreen, capX, capY, SRCCOPY | CAPTUREBLT);
        } else {
            SetStretchBltMode(hMem_, HALFTONE);
            SetBrushOrgEx(hMem_, 0, 0, nullptr);
            ok = StretchBlt(hMem_, 0, 0, outW, outH, hScreen, capX, capY, srcW, srcH, SRCCOPY | CAPTUREBLT);
        }
        ReleaseDC(nullptr, hScreen);
        if (!ok) return false;

        // 合成鼠标指针（控制端使用 0ms 本机指针时跳过合成以消除双指针重影）
        if (drawCursor) {
            CURSORINFO ci = {};
            ci.cbSize = sizeof(ci);
            if (GetCursorInfo(&ci) && (ci.flags & CURSOR_SHOWING) && ci.hCursor) {
                ICONINFO ii = {};
                if (GetIconInfo(ci.hCursor, &ii)) {
                    int cx = (int)((double)(ci.ptScreenPos.x - capX - (int)ii.xHotspot) * outW / std::max(1, srcW));
                    int cy = (int)((double)(ci.ptScreenPos.y - capY - (int)ii.yHotspot) * outH / std::max(1, srcH));
                    DrawIconEx(hMem_, cx, cy, ci.hCursor, 0, 0, 0, nullptr, DI_NORMAL);
                    if (ii.hbmMask) DeleteObject(ii.hbmMask);
                    if (ii.hbmColor) DeleteObject(ii.hbmColor);
                }
            }
        }

        size_t payloadLen = (size_t)outW * outH * 4;
        outRgba.resize(payloadLen);
        const uint32_t* raw = static_cast<const uint32_t*>(bits_);
        uint32_t* dst = reinterpret_cast<uint32_t*>(outRgba.data());
        size_t count = (size_t)outW * outH;
        for (size_t i = 0; i < count; i++) {
            uint32_t px = raw[i];
            dst[i] = ((px & 0x00FF0000u) >> 16) | (px & 0x0000FF00u) | ((px & 0x000000FFu) << 16) | 0xFF000000u;
        }
        return true;
    }

private:
    HDC hMem_ = nullptr;
    HBITMAP hBmp_ = nullptr;
    HGDIOBJ oldObj_ = nullptr;
    void* bits_ = nullptr;
    int bufW_ = 0;
    int bufH_ = 0;
};

// 按桌面代次运行抓屏工作线程：桌面切换时退出重建线程，永远不碰 ERROR_BUSY
static void RunCaptureForDesktop(const std::string& targetDesk) {
    HDESK hDesk = OpenCurrentInputDesktopForControl();
    if (hDesk) {
        if (!SetThreadDesktop(hDesk)) {
            CloseDesktop(hDesk);
            hDesk = nullptr;
        }
    }

    bool secureDesk = IsSecureDesktopName(targetDesk);
    // 启用 1ms 高精度系统定时器，消除 Windows 默认 15.6ms Sleep 粒度把 60fps 拖成 32fps 的问题
    timeBeginPeriod(1);
    LARGE_INTEGER qpcFreq = {};
    QueryPerformanceFrequency(&qpcFreq);
    DxgiCapturer dxgi;
    GdiCapturer gdi;
    std::vector<uint8_t> curRgba;
    std::vector<uint8_t> prevRgba;
    std::vector<uint8_t> tileBuf;
    int prevW = 0, prevH = 0;
    uint64_t lastPipeGen = 0;
    DWORD lastSendTick = 0;
    DWORD nextDxgiTryTick = 0;
    DWORD lastDeskCheckTick = 0;

    int lastDxgiX = 0, lastDxgiY = 0;
    bool lastDrawCursor = g_cap.drawCursor.load();
    while (g_running && g_cap.active.load()) {
        DWORD t0 = GetTickCount();
        if (lastDeskCheckTick == 0 || (t0 - lastDeskCheckTick) >= 250) {
            std::string curDesk = QueryInputDesktopName();
            lastDeskCheckTick = t0;
            if (!curDesk.empty() && !targetDesk.empty() && curDesk != targetDesk) {
                break; // 桌面已切换（Default ↔ Winlogon），跳出重建干净线程
            }
        }

        int capX = g_cap.x.load();
        int capY = g_cap.y.load();
        int capW = g_cap.w.load();
        int capH = g_cap.h.load();
        int maxW = g_cap.maxW.load();
        int fps = std::max(5, std::min(60, g_cap.fps.load()));
        bool drawCursor = g_cap.drawCursor.load();
        bool drawCursorChanged = (drawCursor != lastDrawCursor);
        double frameMs = 1000.0 / fps;
        LARGE_INTEGER qpcStart = {};
        QueryPerformanceCounter(&qpcStart);

        if (capW <= 0) capW = GetSystemMetrics(SM_CXSCREEN);
        if (capH <= 0) capH = GetSystemMetrics(SM_CYSCREEN);
        if (capW <= 0 || capH <= 0) {
            Sleep(50);
            continue;
        }

        bool gotFrame = false;
        int outW = capW, outH = capH;
        DirtyHint hint;
        bool allowPartial = (g_framePipeGen.load() == lastPipeGen) && !drawCursorChanged &&
                            (prevW > 0 && prevH > 0) && (curRgba.size() == (size_t)prevW * prevH * 4);

        // 常规桌面优先尝试 DXGI Desktop Duplication（1-3ms 硬件抓屏）；锁屏/安全桌面或 DXGI 失败时自动走可复用 GDI
        if (!secureDesk) {
            if (dxgi.IsReady() && (capX != lastDxgiX || capY != lastDxgiY)) {
                dxgi.Release();
            }
            if (!dxgi.IsReady() && t0 >= nextDxgiTryTick) {
                if (dxgi.Init(capX, capY)) {
                    lastDxgiX = capX;
                    lastDxgiY = capY;
                } else {
                    nextDxgiTryTick = t0 + 3000;
                }
            }
            if (dxgi.IsReady()) {
                int r = dxgi.Capture(maxW, drawCursor, allowPartial, curRgba, outW, outH, hint);
                if (r == 1) {
                    gotFrame = true;
                } else if (r == 0) {
                    // DXGI 无新画面：若新连接刚接入或 drawCursor 刚切换，立即用 GDI 补发一帧以消除残留指针
                    if (g_framePipeGen.load() != lastPipeGen || drawCursorChanged) {
                        CalcOutSize(capW, capH, maxW, outW, outH);
                        hint = DirtyHint{};
                        gotFrame = gdi.Capture(capX, capY, capW, capH, outW, outH, drawCursor, curRgba);
                    }
                } else {
                    nextDxgiTryTick = t0 + 2000;
                }
            }
        }

        if (!gotFrame && (secureDesk || !dxgi.IsReady())) {
            CalcOutSize(capW, capH, maxW, outW, outH);
            hint = DirtyHint{};
            gotFrame = gdi.Capture(capX, capY, capW, capH, outW, outH, drawCursor, curRgba);
        }

        if (gotFrame) {
            lastDrawCursor = drawCursor;
            SendDeltaFrame(curRgba.data(), outW, outH, hint, prevRgba, prevW, prevH, tileBuf, lastPipeGen, lastSendTick);
        }

        LARGE_INTEGER qpcEnd = {};
        QueryPerformanceCounter(&qpcEnd);
        double elapsedMs = qpcFreq.QuadPart > 0
            ? (double)(qpcEnd.QuadPart - qpcStart.QuadPart) * 1000.0 / (double)qpcFreq.QuadPart
            : (double)(GetTickCount() - t0);
        if (elapsedMs < frameMs) {
            DWORD waitMs = (DWORD)(frameMs - elapsedMs);
            if (waitMs > 0) Sleep(waitMs);
        }
    }

    timeEndPeriod(1);
    dxgi.Release();
    gdi.Release();
    if (hDesk) CloseDesktop(hDesk);
}

static void CaptureLoop() {
    while (g_running) {
        if (!g_cap.active.load()) {
            Sleep(40);
            continue;
        }
        std::string curDesk = QueryInputDesktopName();
        std::thread t(RunCaptureForDesktop, curDesk);
        t.join();
        if (g_running && g_cap.active.load()) {
            Sleep(20);
        }
    }
}

static int RunAgent() {
    SetPriorityClass(GetCurrentProcess(), ABOVE_NORMAL_PRIORITY_CLASS);
    g_inputExec.Start();
    std::thread capThread(CaptureLoop);

    // 帧管道监听线程：Electron 主进程连接 \\.\pipe\starry-night-frame-v1
    std::thread frameServer([]() {
        while (g_running) {
            SECURITY_ATTRIBUTES sa = {};
            PSECURITY_DESCRIPTOR sd = nullptr;
            CreatePipeSecurity(&sa, &sd);
            HANDLE hp = CreateNamedPipeW(
                kFramePipe,
                PIPE_ACCESS_OUTBOUND,
                PIPE_TYPE_BYTE | PIPE_WAIT,
                1, 4 * 1024 * 1024, 65536, 0,
                sd ? &sa : nullptr);
            if (sd) LocalFree(sd);
            if (hp == INVALID_HANDLE_VALUE) {
                Sleep(300);
                continue;
            }
            if (ConnectNamedPipe(hp, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED) {
                {
                    std::lock_guard<std::mutex> lk(g_framePipeMu);
                    if (g_framePipe != INVALID_HANDLE_VALUE) CloseHandle(g_framePipe);
                    g_framePipe = hp;
                    g_framePipeGen.fetch_add(1);
                }
                while (g_running) {
                    {
                        std::lock_guard<std::mutex> lk(g_framePipeMu);
                        if (g_framePipe != hp) break;
                    }
                    Sleep(80);
                }
            } else {
                CloseHandle(hp);
            }
        }
    });

    // 控制指令管道（由 Session 0 服务连接并转发指令）
    while (g_running) {
        SECURITY_ATTRIBUTES sa = {};
        PSECURITY_DESCRIPTOR sd = nullptr;
        CreatePipeSecurity(&sa, &sd);
        HANDLE hp = CreateNamedPipeW(
            kAgentPipe,
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            1, 65536, 65536, 0,
            sd ? &sa : nullptr);
        if (sd) LocalFree(sd);
        if (hp == INVALID_HANDLE_VALUE) {
            Sleep(300);
            continue;
        }
        if (ConnectNamedPipe(hp, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED) {
            PipeLineReader reader;
            std::string line;
            while (g_running && reader.ReadLine(hp, line)) {
                std::string cmd = JsonGetString(line, "cmd");
                if (cmd == "query-desktop") {
                    std::string cur = QueryInputDesktopName();
                    bool locked = IsSecureDesktopName(cur);
                    char buf[256];
                    std::snprintf(buf, sizeof(buf),
                        "{\"ok\":true,\"desktop\":\"%s\",\"locked\":%s}",
                        cur.c_str(), locked ? "true" : "false");
                    WriteLine(hp, buf);
                } else if (cmd == "cursor-info") {
                    CursorSnapshot snap = g_cursorReader.Query();
                    if (snap.ok) {
                        char buf[160];
                        std::snprintf(buf, sizeof(buf),
                            "{\"ok\":true,\"x\":%d,\"y\":%d,\"shape\":\"%s\"}",
                            snap.x, snap.y, snap.shape);
                        WriteLine(hp, buf);
                    } else {
                        WriteLine(hp, "{\"ok\":false}");
                    }
                } else if (cmd == "start-capture") {
                    g_cap.x.store((int)JsonGetNumber(line, "x", 0));
                    g_cap.y.store((int)JsonGetNumber(line, "y", 0));
                    g_cap.w.store((int)JsonGetNumber(line, "w", 0));
                    g_cap.h.store((int)JsonGetNumber(line, "h", 0));
                    g_cap.maxW.store((int)JsonGetNumber(line, "maxW", 1920));
                    g_cap.fps.store((int)JsonGetNumber(line, "fps", 60));
                    g_cap.drawCursor.store(JsonGetBool(line, "drawCursor", true));
                    g_cap.active.store(true);
                    WriteLine(hp, "{\"ok\":true}");
                } else if (cmd == "update-capture") {
                    if (line.find("\"maxW\"") != std::string::npos) {
                        g_cap.maxW.store((int)JsonGetNumber(line, "maxW", 1920));
                    }
                    if (line.find("\"fps\"") != std::string::npos) {
                        g_cap.fps.store((int)JsonGetNumber(line, "fps", 60));
                    }
                    if (line.find("\"drawCursor\"") != std::string::npos) {
                        g_cap.drawCursor.store(JsonGetBool(line, "drawCursor", true));
                    }
                    WriteLine(hp, "{\"ok\":true}");
                } else if (cmd == "stop-capture") {
                    g_cap.active.store(false);
                    WriteLine(hp, "{\"ok\":true}");
                } else if (cmd == "wake") {
                    InputTask task;
                    task.type = "wake";
                    g_inputExec.Enqueue(task);
                    WriteLine(hp, "{\"ok\":true}");
                } else if (cmd == "input") {
                    InputTask task;
                    task.type = JsonGetString(line, "t");
                    if (task.type == "mm" || task.type == "md" || task.type == "mu" || task.type == "wh") {
                        task.btn = (int)JsonGetNumber(line, "b", 0);
                        if (line.find("\"px\"") != std::string::npos && line.find("\"py\"") != std::string::npos) {
                            task.hasPhysPos = true;
                            task.px = (int)JsonGetNumber(line, "px", 0);
                            task.py = (int)JsonGetNumber(line, "py", 0);
                        }
                        if (line.find("\"x\"") != std::string::npos && line.find("\"y\"") != std::string::npos) {
                            task.hasPos = true;
                            task.x = JsonGetNumber(line, "x", 0.0);
                            task.y = JsonGetNumber(line, "y", 0.0);
                        }
                        task.dx = (int)JsonGetNumber(line, "dx", 0);
                        task.dy = (int)JsonGetNumber(line, "dy", 0);
                        g_inputExec.Enqueue(task);
                    } else if (task.type == "kd" || task.type == "ku") {
                        task.vk = (WORD)JsonGetNumber(line, "vk", 0);
                        g_inputExec.Enqueue(task);
                    }
                    WriteLine(hp, "{\"ok\":true}");
                } else if (cmd == "quit") {
                    g_running.store(false);
                    WriteLine(hp, "{\"ok\":true}");
                    break;
                } else {
                    WriteLine(hp, "{\"ok\":false,\"err\":\"unknown\"}");
                }
            }
        }
        DisconnectNamedPipe(hp);
        CloseHandle(hp);
    }

    g_cap.active.store(false);
    g_running.store(false);
    g_cursorReader.Stop();
    g_inputExec.Stop();
    if (capThread.joinable()) capThread.join();
    if (frameServer.joinable()) frameServer.detach();
    return 0;
}

// -----------------------------------------------------------------------------
// Session 0 Windows 服务：拉起并看护当前控制台会话的 --agent 进程
// -----------------------------------------------------------------------------
static std::mutex g_agentMu;
static PROCESS_INFORMATION g_agentProc = {};
static DWORD g_agentSessionId = 0xFFFFFFFF;
static HANDLE g_agentPipe = INVALID_HANDLE_VALUE;
static PipeLineReader g_agentReader;

static void StopAgentLocked() {
    if (g_agentPipe != INVALID_HANDLE_VALUE) {
        WriteLine(g_agentPipe, "{\"cmd\":\"quit\"}");
        CloseHandle(g_agentPipe);
        g_agentPipe = INVALID_HANDLE_VALUE;
        g_agentReader.Reset();
    }
    if (g_agentProc.hProcess) {
        if (WaitForSingleObject(g_agentProc.hProcess, 1500) != WAIT_OBJECT_0) {
            TerminateProcess(g_agentProc.hProcess, 0);
        }
        CloseHandle(g_agentProc.hProcess);
        CloseHandle(g_agentProc.hThread);
        g_agentProc = {};
    }
    g_agentSessionId = 0xFFFFFFFF;
}

static bool EnsureAgentRunningLocked(DWORD sessionId) {
    if (g_agentProc.hProcess) {
        DWORD code = 0;
        if (GetExitCodeProcess(g_agentProc.hProcess, &code) && code == STILL_ACTIVE && g_agentSessionId == sessionId) {
            return true;
        }
        StopAgentLocked();
    }

    HANDLE hSelfToken = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &hSelfToken)) {
        return false;
    }
    HANDLE hDupToken = nullptr;
    if (!DuplicateTokenEx(hSelfToken, MAXIMUM_ALLOWED, nullptr, SecurityImpersonation, TokenPrimary, &hDupToken)) {
        CloseHandle(hSelfToken);
        return false;
    }
    CloseHandle(hSelfToken);

    if (!SetTokenInformation(hDupToken, TokenSessionId, &sessionId, sizeof(sessionId))) {
        CloseHandle(hDupToken);
        return false;
    }

    wchar_t exePath[MAX_PATH] = {};
    GetModuleFileNameW(nullptr, exePath, MAX_PATH);
    std::wstring cmdLine = std::wstring(L"\"") + exePath + L"\" --agent";

    STARTUPINFOW si = {};
    si.cb = sizeof(si);
    si.lpDesktop = const_cast<LPWSTR>(L"winsta0\\winlogon");

    PROCESS_INFORMATION pi = {};
    BOOL ok = CreateProcessAsUserW(
        hDupToken, nullptr, &cmdLine[0], nullptr, nullptr, FALSE,
        CREATE_NO_WINDOW | ABOVE_NORMAL_PRIORITY_CLASS, nullptr, nullptr, &si, &pi);
    CloseHandle(hDupToken);
    if (!ok) return false;

    g_agentProc = pi;
    g_agentSessionId = sessionId;
    return true;
}

static bool SendAgentCommand(const std::string& jsonLine, std::string& reply) {
    std::lock_guard<std::mutex> lk(g_agentMu);
    for (int attempt = 0; attempt < 2; attempt++) {
        DWORD sid = WTSGetActiveConsoleSessionId();
        if (sid == 0xFFFFFFFF) return false;
        if (!EnsureAgentRunningLocked(sid)) return false;

        if (g_agentPipe == INVALID_HANDLE_VALUE) {
            for (int i = 0; i < 25; i++) {
                HANDLE hp = CreateFileW(kAgentPipe, GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
                if (hp != INVALID_HANDLE_VALUE) {
                    g_agentPipe = hp;
                    break;
                }
                Sleep(80);
            }
        }
        if (g_agentPipe == INVALID_HANDLE_VALUE) {
            StopAgentLocked();
            continue;
        }

        if (WriteLine(g_agentPipe, jsonLine) && g_agentReader.ReadLine(g_agentPipe, reply)) {
            return true;
        }
        CloseHandle(g_agentPipe);
        g_agentPipe = INVALID_HANDLE_VALUE;
        g_agentReader.Reset();
    }
    return false;
}

static void HandleCtrlClient(HANDLE hp) {
    PipeLineReader reader;
    std::string line;
    while (g_running && reader.ReadLine(hp, line)) {
        std::string cmd = JsonGetString(line, "cmd");
        if (cmd == "ping") {
            DWORD sid = WTSGetActiveConsoleSessionId();
            std::string agentReply;
            if (SendAgentCommand("{\"cmd\":\"query-desktop\"}", agentReply) &&
                agentReply.find("\"ok\":true") != std::string::npos) {
                std::string desk = JsonGetString(agentReply, "desktop");
                bool locked = IsSecureDesktopName(desk);
                char buf[320];
                std::snprintf(buf, sizeof(buf),
                    "{\"ok\":true,\"version\":\"5\",\"sessionId\":%lu,\"desktop\":\"%s\",\"locked\":%s,\"sas\":true,\"delta\":true,\"cursor\":true}",
                    (unsigned long)sid, desk.c_str(), locked ? "true" : "false");
                WriteLine(hp, buf);
            } else {
                char buf[320];
                std::snprintf(buf, sizeof(buf),
                    "{\"ok\":true,\"version\":\"5\",\"sessionId\":%lu,\"desktop\":\"\",\"locked\":false,\"sas\":true,\"delta\":true,\"cursor\":true}",
                    (unsigned long)sid);
                WriteLine(hp, buf);
            }
        } else if (cmd == "sas") {
            bool ok = TriggerSendSas();
            WriteLine(hp, ok ? "{\"ok\":true}" : "{\"ok\":false,\"err\":\"sas-failed\"}");
        } else if (cmd == "start-capture" || cmd == "update-capture" || cmd == "stop-capture" || cmd == "input" || cmd == "wake" || cmd == "cursor-info") {
            std::string reply;
            if (SendAgentCommand(line, reply)) {
                WriteLine(hp, reply);
            } else {
                WriteLine(hp, "{\"ok\":false,\"err\":\"agent-unavailable\"}");
            }
        } else {
            WriteLine(hp, "{\"ok\":false,\"err\":\"unknown\"}");
        }
    }
    DisconnectNamedPipe(hp);
    CloseHandle(hp);
}

static void ServiceWorker() {
    EnsureSoftwareSasPolicy();
    while (g_running) {
        SECURITY_ATTRIBUTES sa = {};
        PSECURITY_DESCRIPTOR sd = nullptr;
        CreatePipeSecurity(&sa, &sd);
        HANDLE hp = CreateNamedPipeW(
            kCtrlPipe,
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            PIPE_UNLIMITED_INSTANCES,
            65536, 65536, 0,
            sd ? &sa : nullptr);
        if (sd) LocalFree(sd);
        if (hp == INVALID_HANDLE_VALUE) {
            Sleep(500);
            continue;
        }
        if (ConnectNamedPipe(hp, nullptr) || GetLastError() == ERROR_PIPE_CONNECTED) {
            std::thread(HandleCtrlClient, hp).detach();
        } else {
            CloseHandle(hp);
        }
    }
}

static void WINAPI SvcCtrlHandler(DWORD ctrl) {
    if (ctrl == SERVICE_CONTROL_STOP || ctrl == SERVICE_CONTROL_SHUTDOWN) {
        g_svcStatus.dwCurrentState = SERVICE_STOP_PENDING;
        SetServiceStatus(g_svcHandle, &g_svcStatus);
        g_running.store(false);
        if (g_stopEvent) SetEvent(g_stopEvent);
        std::lock_guard<std::mutex> lk(g_agentMu);
        StopAgentLocked();
    }
}

static void WINAPI SvcMain(DWORD, LPWSTR*) {
    g_svcHandle = RegisterServiceCtrlHandlerW(kServiceName, SvcCtrlHandler);
    if (!g_svcHandle) return;

    g_svcStatus.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
    g_svcStatus.dwControlsAccepted = SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN;
    g_svcStatus.dwCurrentState = SERVICE_START_PENDING;
    SetServiceStatus(g_svcHandle, &g_svcStatus);

    g_stopEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    std::thread worker(ServiceWorker);

    g_svcStatus.dwCurrentState = SERVICE_RUNNING;
    SetServiceStatus(g_svcHandle, &g_svcStatus);

    WaitForSingleObject(g_stopEvent, INFINITE);
    g_running.store(false);
    if (worker.joinable()) worker.detach();
    CloseHandle(g_stopEvent);

    g_svcStatus.dwCurrentState = SERVICE_STOPPED;
    SetServiceStatus(g_svcHandle, &g_svcStatus);
}

// -----------------------------------------------------------------------------
// 安装 / 卸载 / 状态 CLI
// -----------------------------------------------------------------------------
static int InstallService() {
    EnsureSoftwareSasPolicy();

    wchar_t exePath[MAX_PATH] = {};
    GetModuleFileNameW(nullptr, exePath, MAX_PATH);
    std::wstring quotedPath = std::wstring(L"\"") + exePath + L"\"";

    SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CREATE_SERVICE);
    if (!scm) { std::printf("OpenSCManager failed: %lu\n", GetLastError()); return 1; }

    SC_HANDLE svc = CreateServiceW(
        scm, kServiceName, kServiceDisplay,
        SERVICE_ALL_ACCESS, SERVICE_WIN32_OWN_PROCESS,
        SERVICE_AUTO_START, SERVICE_ERROR_NORMAL,
        quotedPath.c_str(), nullptr, nullptr, nullptr, nullptr, nullptr);
    if (!svc) {
        DWORD err = GetLastError();
        if (err == ERROR_SERVICE_EXISTS) {
            svc = OpenServiceW(scm, kServiceName, SERVICE_ALL_ACCESS);
            if (svc) {
                // 覆盖安装或路径变动时更新可执行路径与自启配置
                ChangeServiceConfigW(
                    svc, SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START, SERVICE_ERROR_NORMAL,
                    quotedPath.c_str(), nullptr, nullptr, nullptr, nullptr, nullptr, kServiceDisplay);
            }
        } else {
            CloseServiceHandle(scm);
            std::printf("CreateService failed: %lu\n", err);
            return 1;
        }
    }

    if (svc) {
        // 写入服务描述与失败自动重启策略（对标 ToDesk 服务保活）
        SERVICE_DESCRIPTIONW desc = {};
        desc.lpDescription = const_cast<LPWSTR>(kServiceDesc);
        ChangeServiceConfig2W(svc, SERVICE_CONFIG_DESCRIPTION, &desc);

        SC_ACTION actions[3] = {
            { SC_ACTION_RESTART, 1000 },
            { SC_ACTION_RESTART, 3000 },
            { SC_ACTION_RESTART, 5000 }
        };
        SERVICE_FAILURE_ACTIONSW sfa = {};
        sfa.dwResetPeriod = 86400;
        sfa.cActions = 3;
        sfa.lpsaActions = actions;
        ChangeServiceConfig2W(svc, SERVICE_CONFIG_FAILURE_ACTIONS, &sfa);

        StartServiceW(svc, 0, nullptr);
        for (int i = 0; i < 30; i++) {
            SERVICE_STATUS ss = {};
            if (QueryServiceStatus(svc, &ss) && ss.dwCurrentState == SERVICE_RUNNING) break;
            Sleep(100);
        }
        CloseServiceHandle(svc);
    }
    CloseServiceHandle(scm);
    std::printf("StarryNightService installed.\n");
    return 0;
}

static int UninstallService() {
    SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT);
    if (!scm) { std::printf("OpenSCManager failed: %lu\n", GetLastError()); return 1; }
    SC_HANDLE svc = OpenServiceW(scm, kServiceName, SERVICE_STOP | DELETE | SERVICE_QUERY_STATUS);
    if (!svc) {
        CloseServiceHandle(scm);
        std::printf("Service not found.\n");
        return 0;
    }
    SERVICE_STATUS ss = {};
    ControlService(svc, SERVICE_CONTROL_STOP, &ss);
    for (int i = 0; i < 20; i++) {
        if (QueryServiceStatus(svc, &ss) && ss.dwCurrentState == SERVICE_STOPPED) break;
        Sleep(100);
    }
    DeleteService(svc);
    CloseServiceHandle(svc);
    CloseServiceHandle(scm);
    std::printf("StarryNightService uninstalled.\n");
    return 0;
}

static int StatusService() {
    SC_HANDLE scm = OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT);
    if (!scm) return 1;
    SC_HANDLE svc = OpenServiceW(scm, kServiceName, SERVICE_QUERY_STATUS);
    if (!svc) {
        CloseServiceHandle(scm);
        std::printf("not-installed\n");
        return 2;
    }
    SERVICE_STATUS ss = {};
    if (QueryServiceStatus(svc, &ss)) {
        std::printf("state=%lu\n", ss.dwCurrentState);
    }
    CloseServiceHandle(svc);
    CloseServiceHandle(scm);
    return 0;
}

int wmain(int argc, wchar_t* argv[]) {
    EnableDpiAwareness();
    if (argc >= 2) {
        if (wcscmp(argv[1], L"--agent") == 0) return RunAgent();
        if (wcscmp(argv[1], L"--install") == 0) return InstallService();
        if (wcscmp(argv[1], L"--uninstall") == 0) return UninstallService();
        if (wcscmp(argv[1], L"--status") == 0) return StatusService();
    }
    SERVICE_TABLE_ENTRYW table[] = {
        { const_cast<LPWSTR>(kServiceName), SvcMain },
        { nullptr, nullptr }
    };
    if (!StartServiceCtrlDispatcherW(table)) {
        return 1;
    }
    return 0;
}
