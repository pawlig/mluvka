#import "OpusControl.h"
@import Copus;
// Variadické opus_encoder_ctl nelze volat ze Swiftu.
int mluvka_opus_configure(void *encoder, int bitrate) {
    OpusEncoder *e = encoder;
    int result;
#define SET(request, value) if ((result = opus_encoder_ctl(e, request(value))) != OPUS_OK) return result
    SET(OPUS_SET_BITRATE, bitrate);
    SET(OPUS_SET_COMPLEXITY, 10);
    SET(OPUS_SET_VBR, 1);
    SET(OPUS_SET_INBAND_FEC, 1);
    SET(OPUS_SET_PACKET_LOSS_PERC, 10);
    SET(OPUS_SET_DTX, 0);
#undef SET
    return OPUS_OK;
}
