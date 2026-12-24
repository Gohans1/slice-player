#include <stdint.h>
#include <string.h>

static const uint8_t INTER[] = {
#embed "../Inter.ttf"
};

static const uint8_t JETBRAINS_MONO[] = {
#embed "../JetBrainsMono.ttf"
};

static const struct { const uint8_t *data; uint64_t len; } FILES[] = {
    {INTER, sizeof(INTER)},
    {JETBRAINS_MONO, sizeof(JETBRAINS_MONO)},
};

uint64_t blood_ui_fonts_size(uint32_t file) {
    return file < sizeof(FILES) / sizeof(FILES[0]) ? FILES[file].len : 0u;
}

uint64_t blood_ui_fonts_read(uint32_t file, uint8_t *out, uint64_t cap) {
    const uint64_t len = blood_ui_fonts_size(file);
    if (len == 0u || cap < len) return 0u;
    memcpy(out, FILES[file].data, (size_t)len);
    return len;
}
