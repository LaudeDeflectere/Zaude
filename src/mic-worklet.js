// Hands every sample of the microphone to the page, with its exact place in time.
class MicTap extends AudioWorkletProcessor {
  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    if (x) this.port.postMessage({ at: currentFrame, x: x.slice() });
    return true;
  }
}
registerProcessor('mic-tap', MicTap);
