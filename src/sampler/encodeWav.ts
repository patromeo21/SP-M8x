/**
 * Encodes audio as a 16-bit PCM WAV blob with any channel count, so edited
 * samples (e.g. a crop) can be stored and decoded again after a reload.
 */

export interface WavSource {
  numberOfChannels: number;
  sampleRate: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

export function encodePcm16WavBytes(buffer: WavSource): ArrayBuffer {
  const channels = buffer.numberOfChannels;
  if (!Number.isInteger(channels) || channels < 1) throw new RangeError('WAV needs at least one channel.');
  if (!Number.isInteger(buffer.sampleRate) || buffer.sampleRate <= 0) throw new RangeError('Invalid sample rate.');
  const frames = buffer.length;
  const blockAlign = channels * 2;
  const dataBytes = frames * blockAlign;
  const bytes = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(bytes);
  const writeText = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, dataBytes, true);
  const data = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = Math.max(-1, Math.min(1, data[channel][frame] || 0));
      view.setInt16(44 + frame * blockAlign + channel * 2, Math.round(sample < 0 ? sample * 32768 : sample * 32767), true);
    }
  }
  return bytes;
}

export function encodePcm16Wav(buffer: WavSource): Blob {
  return new Blob([encodePcm16WavBytes(buffer)], { type: 'audio/wav' });
}
