#ifndef NOQUITLINGO_MDICT_READER_H
#define NOQUITLINGO_MDICT_READER_H
#include <stdint.h>
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct { uint8_t *json; size_t json_len; uint8_t *bytes; size_t bytes_len; } MdictResponse;
int64_t noquitlingo_mdict_begin(void);
void noquitlingo_mdict_cancel(int64_t id);
void noquitlingo_mdict_finish(int64_t id);
/* Borrowed input/descriptor must stay valid until return. Free response once. */
MdictResponse noquitlingo_mdict_run(int64_t id, int32_t fd, const uint8_t *command, size_t len);
MdictResponse noquitlingo_mdict_speex(int64_t id, const uint8_t *input, size_t len);
void noquitlingo_mdict_free(MdictResponse response);
#ifdef __cplusplus
}
#endif
#endif
