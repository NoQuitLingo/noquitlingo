// Native Faster Whisper large-v3 adapter. CTranslate2 owns generation and DTW;
// the utility process owns the model, PCM and fixed-size output buffers.
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include "ctranslate2/models/whisper.h"

namespace {
using namespace ctranslate2;

// Only expose files that main has verified, including on non-ASCII profile paths.
class Files final : public models::ModelReader {
  std::filesystem::path prefix;
public:
  explicit Files(const wchar_t* path) : prefix(path) {}
  std::string get_model_id() const override { return "large-v3"; }
  std::unique_ptr<std::istream> get_file(const std::string& name, bool binary) override {
    if (name != "config.json" && name != "model.bin" && name != "vocabulary.json")
      return nullptr;
    auto file = std::make_unique<std::ifstream>(
        prefix.wstring() + L"." + std::wstring(name.begin(), name.end()),
        std::ios::in | (binary ? std::ios::binary : std::ios::openmode{}));
    if (!*file) return nullptr;
    return file;
  }
};

// 16 kHz, 25 ms periodic Hann, 10 ms hop, 128 Slaney-normalized mel bands.
// Precompute the windowed Fourier basis once, no extra FFT runtime dependency.
constexpr int bins = 201, window = 400, mels = 128, frames = 3000;
struct Features {
  float cosine[bins][window], sine[bins][window], weights[mels][bins];
  Features() {
    const double step = 2 * std::acos(-1.0) / window;
    for (int k = 0; k < bins; ++k) {
      for (int j = 0; j < window; ++j) {
        const double hann = 0.5 - 0.5 * std::cos(step * j);
        cosine[k][j] = float(std::cos(step * j * k) * hann);
        sine[k][j] = float(std::sin(step * j * k) * hann);
      }
    }
    double hz[mels + 2];
    for (int i = 0; i < mels + 2; ++i) {
      const double m = 45.245640471924965 * i / (mels + 1);
      hz[i] = m < 15 ? m * 200 / 3 : 1000 * std::pow(6.4, (m - 15) / 27);
    }
    for (int i = 0; i < mels; ++i) {
      for (int k = 0; k < bins; ++k) {
        double left = (40 * k - hz[i]) / (hz[i + 1] - hz[i]);
        double right = (hz[i + 2] - 40 * k) / (hz[i + 2] - hz[i + 1]);
        weights[i][k] = float(2 * std::max(0., std::min(left, right)) / (hz[i + 2] - hz[i]));
      }
    }
  }

  StorageView compute(const float* pcm, int count) const {
    StorageView features(Shape{1, mels, frames}, -10.0f);
    auto* values = features.data<float>();
    float peak = -10;
    for (int frame = 0; frame < frames && frame * 160 < count + 200; ++frame) {
      float samples[window], power[bins];
      for (int j = 0; j < window; ++j) {
        const int pos = std::abs(160 * frame + j - window / 2);
        samples[j] = pos < count ? pcm[pos] : 0;
      }
      for (int k = 0; k < bins; ++k) {
        float re = 0, im = 0;
        for (int j = 0; j < window; ++j) {
          re += cosine[k][j] * samples[j];
          im += sine[k][j] * samples[j];
        }
        power[k] = re * re + im * im;
      }
      for (int i = 0; i < mels; ++i) {
        float energy = 0;
        for (int k = 0; k < bins; ++k) energy += weights[i][k] * power[k];
        const float value = std::log10(std::max(energy, 1e-10f));
        values[i * frames + frame] = value;
        peak = std::max(peak, value);
      }
    }
    for (int i = 0; i < mels * frames; ++i)
      values[i] = (std::max(values[i], peak - 8) + 4) / 4;
    return features;
  }
};

struct Session {
  Features features;
  std::shared_ptr<const models::WhisperModel> weights;
  models::Whisper model;
  std::string language;
  explicit Session(const models::ModelLoader& loader) :
      weights(std::static_pointer_cast<const models::WhisperModel>(loader.load().at(0))),
      model(weights, {6}) {}

  int run(const float* pcm, int count, int* tokens, int* jumps) {
    auto encoded = model.encode(features.compute(pcm, count), false).get();
    if (language.empty()) language = model.detect_language(encoded)[0].get().at(0).first;
    const auto& vocab = weights->get_vocabulary();
    std::vector<size_t> start = {50258, vocab.to_id(language), 50360};
    auto prompt = start;
    prompt.push_back(50364); // <|notimestamps|>: align separately on unpadded frames.
    models::WhisperOptions options;
    options.beam_size = 5;
    auto output = model.generate(encoded, std::vector<std::vector<size_t>>{prompt}, options)[0].get();
    auto& ids = output.sequences_ids.at(0);
    if (ids.empty() || ids.size() + prompt.size() >= options.max_length) return -1;
    for (auto id : ids) if (id >= 50257) return -1;
    auto result = model.align(encoded, start, {ids}, {size_t(count / 160)}, 7)[0].get();
    // First frame of each text-index jump, including the terminal boundary.
    size_t next = 0;
    for (const auto& [index, frame] : result.alignments) {
      if (index == next) {
        if (next > ids.size() || frame < 0 || frame * 320 > count) return -1;
        jumps[next++] = int(frame);
      }
    }
    if (next != ids.size() + 1) return -1;
    for (size_t i = 0; i < ids.size(); ++i) tokens[i] = int(ids[i]);
    return int(ids.size());
  }
};
}

extern "C" __declspec(dllexport) Session* whisper_open(const wchar_t* path) noexcept {
  try {
    set_num_threads(6);
    models::ModelLoader loader(std::make_shared<Files>(path));
    loader.compute_type = ComputeType::INT8_FLOAT32;
    return new Session(loader);
  } catch (...) { return nullptr; }
}

extern "C" __declspec(dllexport) int whisper_align(Session* session, const float* pcm,
    int count, int* tokens, int* jumps) noexcept {
  if (!session || !pcm || count < 320 || count > 480000 || !tokens || !jumps) return -1;
  try { return session->run(pcm, count, tokens, jumps); }
  catch (...) { return -1; }
}

extern "C" __declspec(dllexport) void whisper_close(Session* session) noexcept {
  delete session;
}
