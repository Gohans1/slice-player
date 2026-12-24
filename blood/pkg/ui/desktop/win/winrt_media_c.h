// The slice of Windows.Media and Windows.Storage.Streams that media_win.c calls, for plain C.
// The SDK's own headers live in its `winrt` folder, which many C toolchains leave off the include
// path. Methods that are not called keep their vtable slot as `void *`.
#pragma once

#include <windows.h>
#include <unknwn.h>
#include <stdint.h>

typedef struct HSTRING__ *HSTRING;
typedef struct HSTRING_BUFFER__ *HSTRING_BUFFER;
typedef struct { void *reserved[sizeof(void *) == 8 ? 3 : 5]; } HSTRING_HEADER;
typedef struct { int64_t value; } EventRegistrationToken;

STDAPI RoGetActivationFactory(HSTRING name, REFIID riid, void **out);
STDAPI WindowsCreateStringReference(const wchar_t *text, UINT32 len, HSTRING_HEADER *header, HSTRING *out);
STDAPI WindowsPreallocateStringBuffer(UINT32 len, wchar_t **chars, HSTRING_BUFFER *out);
STDAPI WindowsPromoteStringBuffer(HSTRING_BUFFER buffer, HSTRING *out);
STDAPI WindowsDeleteStringBuffer(HSTRING_BUFFER buffer);
STDAPI WindowsDeleteString(HSTRING text);
STDAPI CreateRandomAccessStreamOverStream(IStream *stream, int options, REFIID riid, void **out);

typedef struct Controls Controls;
typedef struct Updater Updater;
typedef struct MusicProperties MusicProperties;
typedef struct PressedArgs PressedArgs;
typedef struct PressedHandler PressedHandler;
typedef struct ControlsInterop ControlsInterop;
typedef struct StreamReferenceStatics StreamReferenceStatics;

#define WINRT_IUNKNOWN(T) \
    HRESULT (STDMETHODCALLTYPE *QueryInterface)(T *self, REFIID riid, void **out); \
    ULONG (STDMETHODCALLTYPE *AddRef)(T *self); \
    ULONG (STDMETHODCALLTYPE *Release)(T *self)
#define WINRT_IINSPECTABLE(T) WINRT_IUNKNOWN(T); void *GetIids; void *GetRuntimeClassName; void *GetTrustLevel

typedef enum { PLAYBACK_CLOSED = 0, PLAYBACK_PLAYING = 3, PLAYBACK_PAUSED = 4 } PlaybackStatus;
typedef enum { BUTTON_PLAY = 0, BUTTON_PAUSE = 1, BUTTON_NEXT = 6, BUTTON_PREVIOUS = 7 } PressedButton;
typedef enum { PLAYBACK_TYPE_MUSIC = 1 } PlaybackType;

struct Controls { const struct ControlsVtbl *vtbl; };
typedef struct ControlsVtbl {
    WINRT_IINSPECTABLE(Controls);
    void *get_PlaybackStatus;
    HRESULT (STDMETHODCALLTYPE *put_PlaybackStatus)(Controls *self, PlaybackStatus status);
    HRESULT (STDMETHODCALLTYPE *get_DisplayUpdater)(Controls *self, Updater **out);
    void *get_SoundLevel;
    void *get_IsEnabled;
    HRESULT (STDMETHODCALLTYPE *put_IsEnabled)(Controls *self, BYTE on);
    void *get_IsPlayEnabled;
    HRESULT (STDMETHODCALLTYPE *put_IsPlayEnabled)(Controls *self, BYTE on);
    void *get_IsStopEnabled; void *put_IsStopEnabled;
    void *get_IsPauseEnabled;
    HRESULT (STDMETHODCALLTYPE *put_IsPauseEnabled)(Controls *self, BYTE on);
    void *get_IsRecordEnabled; void *put_IsRecordEnabled;
    void *get_IsFastForwardEnabled; void *put_IsFastForwardEnabled;
    void *get_IsRewindEnabled; void *put_IsRewindEnabled;
    void *get_IsPreviousEnabled;
    HRESULT (STDMETHODCALLTYPE *put_IsPreviousEnabled)(Controls *self, BYTE on);
    void *get_IsNextEnabled;
    HRESULT (STDMETHODCALLTYPE *put_IsNextEnabled)(Controls *self, BYTE on);
    void *get_IsChannelUpEnabled; void *put_IsChannelUpEnabled;
    void *get_IsChannelDownEnabled; void *put_IsChannelDownEnabled;
    HRESULT (STDMETHODCALLTYPE *add_ButtonPressed)(Controls *self, PressedHandler *handler, EventRegistrationToken *out);
    HRESULT (STDMETHODCALLTYPE *remove_ButtonPressed)(Controls *self, EventRegistrationToken token);
    void *add_PropertyChanged; void *remove_PropertyChanged;
} ControlsVtbl;

struct Updater { const struct UpdaterVtbl *vtbl; };
typedef struct UpdaterVtbl {
    WINRT_IINSPECTABLE(Updater);
    void *get_Type;
    HRESULT (STDMETHODCALLTYPE *put_Type)(Updater *self, PlaybackType type);
    void *get_AppMediaId; void *put_AppMediaId;
    void *get_Thumbnail;
    HRESULT (STDMETHODCALLTYPE *put_Thumbnail)(Updater *self, IUnknown *stream_reference);
    HRESULT (STDMETHODCALLTYPE *get_MusicProperties)(Updater *self, MusicProperties **out);
    void *get_VideoProperties; void *get_ImageProperties; void *CopyFromFileAsync; void *ClearAll;
    HRESULT (STDMETHODCALLTYPE *Update)(Updater *self);
} UpdaterVtbl;

struct MusicProperties { const struct MusicPropertiesVtbl *vtbl; };
typedef struct MusicPropertiesVtbl {
    WINRT_IINSPECTABLE(MusicProperties);
    void *get_Title;
    HRESULT (STDMETHODCALLTYPE *put_Title)(MusicProperties *self, HSTRING text);
    void *get_AlbumArtist; void *put_AlbumArtist;
    void *get_Artist;
    HRESULT (STDMETHODCALLTYPE *put_Artist)(MusicProperties *self, HSTRING text);
} MusicPropertiesVtbl;

struct PressedArgs { const struct PressedArgsVtbl *vtbl; };
typedef struct PressedArgsVtbl {
    WINRT_IINSPECTABLE(PressedArgs);
    HRESULT (STDMETHODCALLTYPE *get_Button)(PressedArgs *self, PressedButton *out);
} PressedArgsVtbl;

struct PressedHandler { const struct PressedHandlerVtbl *vtbl; };
typedef struct PressedHandlerVtbl {
    WINRT_IUNKNOWN(PressedHandler);
    HRESULT (STDMETHODCALLTYPE *Invoke)(PressedHandler *self, Controls *sender, PressedArgs *args);
} PressedHandlerVtbl;

struct ControlsInterop { const struct ControlsInteropVtbl *vtbl; };
typedef struct ControlsInteropVtbl {
    WINRT_IINSPECTABLE(ControlsInterop);
    HRESULT (STDMETHODCALLTYPE *GetForWindow)(ControlsInterop *self, HWND window, REFIID riid, void **out);
} ControlsInteropVtbl;

struct StreamReferenceStatics { const struct StreamReferenceStaticsVtbl *vtbl; };
typedef struct StreamReferenceStaticsVtbl {
    WINRT_IINSPECTABLE(StreamReferenceStatics);
    void *CreateFromFile; void *CreateFromUri;
    HRESULT (STDMETHODCALLTYPE *CreateFromStream)(StreamReferenceStatics *self, IUnknown *stream, IUnknown **out);
} StreamReferenceStaticsVtbl;
