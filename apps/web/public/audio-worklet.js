class AudioRecorderProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const size = options?.processorOptions?.bufferSize;
    this.bufferSize = Number.isInteger(size) && size >= 128 && size <= 4096 ? size : 4096;
    this.buffer = new Float32Array(this.bufferSize);
    this.index = 0;
    this.port.onmessage = (event) => {
      const message = event.data;
      if (!message || message.type !== "flush") return;
      if (this.index > 0) {
        this.port.postMessage(this.buffer.slice(0, this.index));
        this.index = 0;
      }
      this.port.postMessage({
        type: "flushed",
        request_id: message.request_id,
      });
    };
  }

  process(inputs) {
    const input = inputs[0];

    if (input && input.length > 0) {
      const channelData = input[0];
      for (let i = 0; i < channelData.length; i++) {
        this.buffer[this.index++] = channelData[i];
        if (this.index >= this.bufferSize) {
          this.port.postMessage(this.buffer.slice());
          this.index = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("audio-recorder-processor", AudioRecorderProcessor);
