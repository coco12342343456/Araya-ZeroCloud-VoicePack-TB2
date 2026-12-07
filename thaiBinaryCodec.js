// thaiBinaryCodec.js — Zero-Cloud Offline Binary TX -> RX Voice Pipe (Protocol TB2\0)
// Stream Header (6B): ['T','B','2',0x00] + frameCount (Uint16LE)
// Frame Header  (8B): [flags(u8), pauseMs(u16LE), pitchCents(i8), ratePct(i8), volPct(u8), byteLen(u16LE)]
// Payload: ASCII 0x01..0x7E (1B), Thai U+0E00..U+0E7F -> 0x80..0xFF (1B/char, ~55-59% compression)

const FLAG_THAI     = 1 << 0;
const FLAG_QUESTION = 1 << 1;
const FLAG_EXCLAIM  = 1 << 2;
const FLAG_ELLIPSIS = 1 << 3;
const FLAG_FINAL    = 1 << 4;
const FLAG_URGENT   = 1 << 5;
const FLAG_WHISPER  = 1 << 6;
const FLAG_PLAYFUL  = 1 << 7;

class ThaiBinaryCodec {
  static encodeCompactThaiBytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 0x01 && code <= 0x7E) {
        out.push(code);
      } else if (code >= 0x0E00 && code <= 0x0E7F) {
        out.push(0x80 | (code - 0x0E00));
      } else {
        out.push(0x7F, code & 0xFF, (code >> 8) & 0xFF);
      }
    }
    return new Uint8Array(out);
  }

  static decodeCompactThaiBytes(bytes, start, len) {
    let out = "";
    const end = start + len;
    let i = start;
    while (i < end) {
      const b = bytes[i++];
      if (b === 0x7F && i + 1 < end) {
        const lo = bytes[i++];
        const hi = bytes[i++];
        out += String.fromCharCode(lo | (hi << 8));
      } else if (b >= 0x80) {
        out += String.fromCharCode(0x0E00 + (b & 0x7F));
      } else {
        out += String.fromCharCode(b);
      }
    }
    return out;
  }

  static detectFrameVoiceState(phrase, isFinal, urgent = false) {
    let flags = 0;
    if (/[\u0E00-\u0E7F]/.test(phrase)) flags |= FLAG_THAI;
    if (/[?？]/.test(phrase)) flags |= FLAG_QUESTION;
    if (/[!！]/.test(phrase)) flags |= FLAG_EXCLAIM;
    if (/(\.\.\.|…)/.test(phrase)) flags |= FLAG_ELLIPSIS;
    if (isFinal) flags |= FLAG_FINAL;
    if (urgent) flags |= FLAG_URGENT;

    let pauseMs = isFinal ? 180 : 95;
    let pitchCents = 0;
    let ratePct = 0;
    let volPct = 95;

    if (flags & FLAG_QUESTION) { pitchCents += 14; pauseMs += 40; }
    if (flags & FLAG_EXCLAIM)  { pitchCents += 10; ratePct += 8; volPct = 100; }
    if (flags & FLAG_ELLIPSIS) { ratePct -= 10; pauseMs += 80; }
    if (flags & FLAG_URGENT)   { ratePct += 12; pitchCents += 6; volPct = 100; }

    return { flags, pauseMs, pitchCents, ratePct, volPct };
  }

  static packStream(phrases, urgent = false) {
    const encodedFrames = phrases.map((p, idx) => {
      const state = this.detectFrameVoiceState(p, idx === phrases.length - 1, urgent);
      const payload = this.encodeCompactThaiBytes(p);
      return { state, payload };
    });

    let totalBytes = 6; // Magic 'TB2\0' (4B) + frameCount (2B)
    for (const f of encodedFrames) totalBytes += 8 + f.payload.length;

    const stream = new Uint8Array(totalBytes);
    const view = new DataView(stream.buffer);

    // Stream Header
    stream[0] = 0x54; // 'T'
    stream[1] = 0x42; // 'B'
    stream[2] = 0x32; // '2'
    stream[3] = 0x00;
    view.setUint16(4, encodedFrames.length, true);

    let offset = 6;
    for (const f of encodedFrames) {
      view.setUint8(offset, f.state.flags);
      view.setUint16(offset + 1, f.state.pauseMs, true);
      view.setInt8(offset + 3, f.state.pitchCents);
      view.setInt8(offset + 4, f.state.ratePct);
      view.setUint8(offset + 5, f.state.volPct);
      view.setUint16(offset + 6, f.payload.length, true);
      stream.set(f.payload, offset + 8);
      offset += 8 + f.payload.length;
    }
    return stream;
  }

  // O(1) On-Demand Single Frame Decoder
  static receiveBinaryVoiceFrame(stream, targetIndex) {
    if (!stream || stream.length < 6) return null;
    if (stream[0] !== 0x54 || stream[1] !== 0x42 || stream[2] !== 0x32 || stream[3] !== 0x00) return null;

    const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
    const frameCount = view.getUint16(4, true);
    if (targetIndex < 0 || targetIndex >= frameCount) return null;

    let offset = 6;
    for (let i = 0; i < frameCount; i++) {
      if (offset + 8 > stream.length) return null;
      const byteLen = view.getUint16(offset + 6, true);
      if (i === targetIndex) {
        const flags = view.getUint8(offset);
        const pauseMs = view.getUint16(offset + 1, true);
        const pitchDelta = view.getInt8(offset + 3) / 100.0;
        const rateDelta = view.getInt8(offset + 4) / 100.0;
        const volume = view.getUint8(offset + 5) / 100.0;
        const text = this.decodeCompactThaiBytes(stream, offset + 8, byteLen);
        return {
          index: i,
          total: frameCount,
          isThai: Boolean(flags & FLAG_THAI),
          isFinal: Boolean(flags & FLAG_FINAL),
          pauseAfterMs: Math.max(85, pauseMs),
          pitchDelta,
          rateDelta,
          volume,
          text
        };
      }
      offset += 8 + byteLen;
    }
    return null;
  }
}

window.ThaiBinaryCodec = ThaiBinaryCodec;
