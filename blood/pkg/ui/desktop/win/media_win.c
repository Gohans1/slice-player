// The Windows media overlay and the keyboard's media keys, through System Media Transport Controls.
// Every function runs on the window's thread; button presses arrive on a system thread, which only
// queues them under `g_lock` and posts the window a message so that its event wait returns.
#include "winrt_media_c.h"

#include <initguid.h>
#include <shlwapi.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "../desktop_abi.h"

DEFINE_GUID(ID_AGILE_OBJECT, 0x94ea2b94, 0xe9cc, 0x49e0, 0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90);
DEFINE_GUID(ID_CONTROLS_INTEROP, 0xddb0472d, 0xc911, 0x4a1f, 0x86, 0xd9, 0xdc, 0x3d, 0x71, 0xa9, 0x5f, 0x5a);
DEFINE_GUID(ID_CONTROLS, 0x99fa3ff4, 0x1742, 0x42a6, 0x90, 0x2e, 0x08, 0x7d, 0x41, 0xf9, 0x65, 0xec);
DEFINE_GUID(ID_PRESSED_HANDLER, 0x0557e996, 0x7b23, 0x5bae, 0xaa, 0x81, 0xea, 0x0d, 0x67, 0x11, 0x43, 0xa4);
DEFINE_GUID(ID_RANDOM_STREAM, 0x905a0fe1, 0xbc53, 0x11df, 0x8c, 0x49, 0x00, 0x1e, 0x4f, 0xc6, 0x86, 0xda);
DEFINE_GUID(ID_STREAM_REFERENCE_STATICS, 0x857309dc, 0x3fbf, 0x4e7d, 0x98, 0x6f, 0xef, 0x3b, 0x1a, 0x07, 0xa9, 0x64);

#define BUTTON_CAP 16u

static SRWLOCK g_lock = SRWLOCK_INIT;
static HWND g_window;
static uint32_t g_buttons[BUTTON_CAP];
static uint32_t g_button_count;

// Touched by the window's thread only.
static Controls *g_controls;
static Updater *g_updater;
static EventRegistrationToken g_pressed;

static HRESULT STDMETHODCALLTYPE handler_query(PressedHandler *self, REFIID riid, void **out) {
    if (!out) return E_POINTER;
    if (IsEqualIID(riid, &IID_IUnknown) || IsEqualIID(riid, &ID_AGILE_OBJECT) || IsEqualIID(riid, &ID_PRESSED_HANDLER)) {
        *out = self;
        return S_OK;
    }
    *out = NULL;
    return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE handler_add_ref(PressedHandler *self) { (void)self; return 2u; }
static ULONG STDMETHODCALLTYPE handler_release(PressedHandler *self) { (void)self; return 1u; }

static HRESULT STDMETHODCALLTYPE handler_invoke(PressedHandler *self, Controls *sender, PressedArgs *args) {
    (void)self; (void)sender;
    PressedButton button;
    HRESULT hr = args->vtbl->get_Button(args, &button);
    if (FAILED(hr)) return hr;
    uint32_t code;
    switch (button) {
    case BUTTON_PLAY: code = BLOOD_DESKTOP_MEDIA_PLAY; break;
    case BUTTON_PAUSE: code = BLOOD_DESKTOP_MEDIA_PAUSE; break;
    case BUTTON_NEXT: code = BLOOD_DESKTOP_MEDIA_NEXT; break;
    case BUTTON_PREVIOUS: code = BLOOD_DESKTOP_MEDIA_PREVIOUS; break;
    default: return S_OK;
    }
    AcquireSRWLockExclusive(&g_lock);
    if (g_window && g_button_count < BUTTON_CAP) {
        g_buttons[g_button_count++] = code;
        (void)PostMessageW(g_window, WM_NULL, 0u, 0);
    }
    ReleaseSRWLockExclusive(&g_lock);
    return S_OK;
}

static const PressedHandlerVtbl g_handler_vtbl = { handler_query, handler_add_ref, handler_release, handler_invoke };
static PressedHandler g_handler = { &g_handler_vtbl };

static HRESULT activation_factory(const wchar_t *name, REFIID riid, void **out) {
    HSTRING_HEADER header;
    HSTRING text = NULL;
    HRESULT hr = WindowsCreateStringReference(name, (UINT32)wcslen(name), &header, &text);
    return FAILED(hr) ? hr : RoGetActivationFactory(text, riid, out);
}

static void detach(void) {
    AcquireSRWLockExclusive(&g_lock);
    g_window = NULL;
    g_button_count = 0u;
    ReleaseSRWLockExclusive(&g_lock);
    if (g_controls) {
        (void)g_controls->vtbl->remove_ButtonPressed(g_controls, g_pressed);
        (void)g_controls->vtbl->put_IsEnabled(g_controls, false);
    }
    if (g_updater) g_updater->vtbl->Release(g_updater);
    if (g_controls) g_controls->vtbl->Release(g_controls);
    g_updater = NULL;
    g_controls = NULL;
}

int32_t blood_ui_desktop_media_attach(uint64_t window) {
    detach();
    if (window == 0u) return BLOOD_DESKTOP_OK;
    HWND hwnd = (HWND)(uintptr_t)window;
    if (!IsWindow(hwnd)) return BLOOD_DESKTOP_ERR_INVALID_ARG;

    ControlsInterop *interop = NULL;
    HRESULT hr = activation_factory(L"Windows.Media.SystemMediaTransportControls",
        &ID_CONTROLS_INTEROP, (void **)&interop);
    if (FAILED(hr)) return BLOOD_DESKTOP_ERR_UNSUPPORTED;
    hr = interop->vtbl->GetForWindow(interop, hwnd, &ID_CONTROLS, (void **)&g_controls);
    interop->vtbl->Release(interop);
    if (FAILED(hr)) return BLOOD_DESKTOP_ERR_FAILED;

    Controls *c = g_controls;
    hr = c->vtbl->get_DisplayUpdater(c, &g_updater);
    if (SUCCEEDED(hr)) hr = c->vtbl->put_IsPlayEnabled(c, true);
    if (SUCCEEDED(hr)) hr = c->vtbl->put_IsPauseEnabled(c, true);
    if (SUCCEEDED(hr)) hr = c->vtbl->put_IsNextEnabled(c, true);
    if (SUCCEEDED(hr)) hr = c->vtbl->put_IsPreviousEnabled(c, true);
    if (SUCCEEDED(hr)) hr = c->vtbl->put_IsEnabled(c, false);
    if (SUCCEEDED(hr)) hr = c->vtbl->add_ButtonPressed(c, &g_handler, &g_pressed);
    if (FAILED(hr)) {
        detach();
        return BLOOD_DESKTOP_ERR_FAILED;
    }
    AcquireSRWLockExclusive(&g_lock);
    g_window = hwnd;
    ReleaseSRWLockExclusive(&g_lock);
    return BLOOD_DESKTOP_OK;
}

static HRESULT text_from_utf8(const uint8_t *text, uint64_t len, HSTRING *out) {
    *out = NULL;
    if (len == 0u) return S_OK;
    if (len > INT_MAX) return E_INVALIDARG;
    int units = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)len, NULL, 0);
    if (units <= 0) return E_INVALIDARG;
    wchar_t *chars = NULL;
    HSTRING_BUFFER buffer = NULL;
    HRESULT hr = WindowsPreallocateStringBuffer((UINT32)units, &chars, &buffer);
    if (FAILED(hr)) return hr;
    (void)MultiByteToWideChar(CP_UTF8, 0u, (const char *)text, (int)len, chars, units);
    hr = WindowsPromoteStringBuffer(buffer, out);
    if (FAILED(hr)) (void)WindowsDeleteStringBuffer(buffer);
    return hr;
}

static HRESULT thumbnail_from_image(const uint8_t *image, uint64_t len, IUnknown **out) {
    *out = NULL;
    if (len == 0u) return S_OK;
    if (len > UINT_MAX) return E_INVALIDARG;
    IStream *bytes = SHCreateMemStream(image, (UINT)len);
    if (!bytes) return E_OUTOFMEMORY;
    IUnknown *stream = NULL;
    HRESULT hr = CreateRandomAccessStreamOverStream(bytes, 0, &ID_RANDOM_STREAM, (void **)&stream);
    bytes->lpVtbl->Release(bytes);
    if (FAILED(hr)) return hr;
    StreamReferenceStatics *statics = NULL;
    hr = activation_factory(L"Windows.Storage.Streams.RandomAccessStreamReference",
        &ID_STREAM_REFERENCE_STATICS, (void **)&statics);
    if (SUCCEEDED(hr)) {
        hr = statics->vtbl->CreateFromStream(statics, stream, out);
        statics->vtbl->Release(statics);
    }
    stream->lpVtbl->Release(stream);
    return hr;
}

int32_t blood_ui_desktop_media_show(
    const uint8_t *title, uint64_t title_len,
    const uint8_t *artist, uint64_t artist_len,
    const uint8_t *artwork, uint64_t artwork_len
) {
    if (!g_updater) return BLOOD_DESKTOP_ERR_INVALID_ARG;
    HSTRING title_text = NULL;
    HSTRING artist_text = NULL;
    IUnknown *thumbnail = NULL;
    MusicProperties *music = NULL;
    HRESULT hr = text_from_utf8(title, title_len, &title_text);
    if (SUCCEEDED(hr)) hr = text_from_utf8(artist, artist_len, &artist_text);
    if (SUCCEEDED(hr)) hr = thumbnail_from_image(artwork, artwork_len, &thumbnail);
    if (SUCCEEDED(hr)) hr = g_updater->vtbl->put_Type(g_updater, PLAYBACK_TYPE_MUSIC);
    if (SUCCEEDED(hr)) hr = g_updater->vtbl->get_MusicProperties(g_updater, &music);
    if (SUCCEEDED(hr)) hr = music->vtbl->put_Title(music, title_text);
    if (SUCCEEDED(hr)) hr = music->vtbl->put_Artist(music, artist_text);
    if (SUCCEEDED(hr)) hr = g_updater->vtbl->put_Thumbnail(g_updater, thumbnail);
    if (SUCCEEDED(hr)) hr = g_updater->vtbl->Update(g_updater);
    if (music) music->vtbl->Release(music);
    if (thumbnail) thumbnail->lpVtbl->Release(thumbnail);
    (void)WindowsDeleteString(artist_text);
    (void)WindowsDeleteString(title_text);
    return SUCCEEDED(hr) ? BLOOD_DESKTOP_OK : hr == E_INVALIDARG ? BLOOD_DESKTOP_ERR_INVALID_ARG : BLOOD_DESKTOP_ERR_FAILED;
}

int32_t blood_ui_desktop_media_playback(uint32_t playback) {
    if (!g_controls) return BLOOD_DESKTOP_ERR_INVALID_ARG;
    PlaybackStatus status;
    switch (playback) {
    case BLOOD_DESKTOP_MEDIA_STOPPED: status = PLAYBACK_CLOSED; break;
    case BLOOD_DESKTOP_MEDIA_PLAYING: status = PLAYBACK_PLAYING; break;
    case BLOOD_DESKTOP_MEDIA_PAUSED: status = PLAYBACK_PAUSED; break;
    default: return BLOOD_DESKTOP_ERR_INVALID_ARG;
    }
    HRESULT hr = g_controls->vtbl->put_PlaybackStatus(g_controls, status);
    if (SUCCEEDED(hr)) hr = g_controls->vtbl->put_IsEnabled(g_controls, playback != BLOOD_DESKTOP_MEDIA_STOPPED);
    return SUCCEEDED(hr) ? BLOOD_DESKTOP_OK : BLOOD_DESKTOP_ERR_FAILED;
}

uint32_t blood_ui_desktop_media_take_button(void) {
    AcquireSRWLockExclusive(&g_lock);
    uint32_t code = BLOOD_DESKTOP_MEDIA_NONE;
    if (g_button_count > 0u) {
        code = g_buttons[0];
        g_button_count -= 1u;
        memmove(g_buttons, g_buttons + 1, g_button_count * sizeof(g_buttons[0]));
    }
    ReleaseSRWLockExclusive(&g_lock);
    return code;
}
