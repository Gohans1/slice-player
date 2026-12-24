#include <stdint.h>
#include <string.h>

// Started from the desktop, the program gets no console window.
#pragma comment(linker, "/subsystem:windows")
#pragma comment(linker, "/entry:mainCRTStartup")

static const uint8_t ICON[] = {
#embed "slice-player.ico"
};

uint64_t slice_player_icon_size(void) { return sizeof(ICON); }

uint64_t slice_player_icon_read(uint8_t *out, uint64_t room) {
    if (room < sizeof(ICON)) return 0u;
    memcpy(out, ICON, sizeof(ICON));
    return sizeof(ICON);
}
