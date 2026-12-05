/**
 * SP-M8x skip-back recorder (Stage 4.5d): keeps the most recent master output in a ring and,
 * when asked, copies a window of it out. Runs always-on, so it does nothing else.
 */
class SkipBackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = null;
    this.right = null;
    this.capacity = 0;
    /** Frame number just after the newest stored frame, and how many frames are stored. */
    this.latest = 0;
    this.filled = 0;
    this.closed = false;
    this.port.onmessage = (event) => {
      const data = event.data;
      if (data.type === 'init') {
        this.capacity = data.capacity;
        this.left = new Float32Array(this.capacity);
        this.right = new Float32Array(this.capacity);
        this.filled = 0;
      } else if (data.type === 'grab') {
        this.grab(data.endFrame, data.length);
      } else if (data.type === 'close') {
        this.closed = true;
        this.left = null;
        this.right = null;
      }
    };
  }

  grab(endFrame, length) {
    const oldest = this.latest - this.filled;
    if (!this.left || length <= 0 || endFrame > this.latest || endFrame - length < oldest) {
      this.port.postMessage({ type: 'short', available: this.filled });
      return;
    }
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const index = (endFrame - length + i) % this.capacity;
      left[i] = this.left[index];
      right[i] = this.right[index];
    }
    this.port.postMessage({ type: 'grab', left, right, length }, [left.buffer, right.buffer]);
  }

  process(inputs, outputs) {
    if (this.closed) return false;
    const frames = outputs[0] && outputs[0][0] ? outputs[0][0].length : 128;
    if (!this.left) {
      this.latest = currentFrame + frames;
      return true;
    }
    const input = inputs[0] || [];
    const inLeft = input[0];
    const inRight = input[1] || inLeft;
    for (let i = 0; i < frames; i++) {
      const index = (currentFrame + i) % this.capacity;
      this.left[index] = inLeft ? inLeft[i] : 0;
      this.right[index] = inRight ? inRight[i] : 0;
    }
    this.latest = currentFrame + frames;
    this.filled = Math.min(this.capacity, this.filled + frames);
    return true;
  }
}

registerProcessor('sp-m8x-skipback', SkipBackProcessor);
