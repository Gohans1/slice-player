// One running copy of an app per user session. The first process owns a named block of shared memory
// for as long as it lives, and writes the window there that later starts bring to the front.
#include <windows.h>
#include <stdint.h>

#include "../desktop_abi.h"

#define NAME_CAP 200

static uint64_t *g_window;

int32_t blood_ui_desktop_instance_claim(const uint8_t *app, uint64_t app_len, uint32_t *out_running) {
    static const wchar_t prefix[] = L"Local\\";
    enum { PREFIX = sizeof(prefix) / sizeof(prefix[0]) - 1 };
    if (!out_running) return BLOOD_DESKTOP_ERR_INVALID_ARG;
    *out_running = 0u;
    if (g_window) return BLOOD_DESKTOP_OK;

    wchar_t name[PREFIX + NAME_CAP + 1] = {0};
    if (!app || app_len == 0u || app_len > NAME_CAP) return BLOOD_DESKTOP_ERR_INVALID_ARG;
    for (uint64_t i = 0u; i < app_len; i++) {
        if (app[i] == '\\' || app[i] == 0u) return BLOOD_DESKTOP_ERR_INVALID_ARG;
    }
    for (int i = 0; i < PREFIX; i++) name[i] = prefix[i];
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)app, (int)app_len, name + PREFIX, NAME_CAP) <= 0) {
        return BLOOD_DESKTOP_ERR_INVALID_ARG;
    }

    HANDLE block = CreateFileMappingW(INVALID_HANDLE_VALUE, NULL, PAGE_READWRITE, 0u, sizeof(uint64_t), name);
    if (!block) return BLOOD_DESKTOP_ERR_FAILED;
    BOOL running = GetLastError() == ERROR_ALREADY_EXISTS;
    uint64_t *window = (uint64_t *)MapViewOfFile(block, FILE_MAP_ALL_ACCESS, 0u, 0u, sizeof(uint64_t));
    if (window && !running) {
        // `block` stays open: Windows frees the name with the last handle, even while a view is mapped.
        g_window = window;
        return BLOOD_DESKTOP_OK;
    }
    (void)CloseHandle(block);
    if (!window) return BLOOD_DESKTOP_ERR_FAILED;

    *out_running = 1u;
    HWND hwnd = (HWND)(uintptr_t)(uint64_t)InterlockedCompareExchange64((volatile LONG64 *)window, 0, 0);
    (void)UnmapViewOfFile(window);
    if (hwnd && IsWindow(hwnd)) {
        if (IsIconic(hwnd)) (void)ShowWindowAsync(hwnd, SW_RESTORE);
        (void)SetForegroundWindow(hwnd);
    }
    return BLOOD_DESKTOP_OK;
}

int32_t blood_ui_desktop_instance_publish(uint64_t window) {
    if (!g_window) return BLOOD_DESKTOP_ERR_INVALID_ARG;
    (void)InterlockedExchange64((volatile LONG64 *)g_window, (LONG64)window);
    return BLOOD_DESKTOP_OK;
}
