// araya_voice.js — Zero-Cloud Bilingual Voice Engine (TB2\0 Binary Pipe + Sanitizer + Dual-Route Playback)
class ArayaSecretaryVoice {
  constructor(dictData = null) {
    this.synth = window.speechSynthesis;
    this.thaiVoice = null;
    this.engVoice = null;
    this.activeUtterance = null; // Prevent GC from dropping audio mid-sentence
    this.activeBinaryStream = null;
    this.playbackTimer = null;
    this.isSpeaking = false;

    this.preset = { baseRate: 1.02, basePitch: 1.08, baseVol: 0.96 };
    this.dict = dictData || window.ARAYA_PHONETIC_DICT || {
      preserveInitialR: ["รัก", "รวย", "รอด", "ร้อน", "แรง", "เร็ว", "รบ", "เริ่ม", "รู้", "ราคา", "รับ", "ระบบ", "เรียบร้อย", "รอ"],
      abbreviations: { "AI": "เอไอ", "UI": "ยูไอ", "API": "เอพีไอ", "TTS": "ทีทีเอส", "FPS": "เอฟพีเอส", "JSON": "เจสัน", "HEX": "เฮกซ์", "XOR": "เอ็กซ์ออร์", "MCP": "เอ็มซีพี", "EXE": "อีเอ็กซ์อี" },
      phoneticDict: { "อารยา": "อา-ระ-ยา", "สวัสดี": "สะ-หวัด-ดี", "รับทราบ": "รับ-ซาบ", "เรียบร้อย": "เรียบ-ร้อย", "ตรวจสอบ": "ตรวจ-สอบ", "พี่ใหญ่": "พี่-ใหญ่", "น้องเล็ก": "น้อง-เล็ก" },
      engToThaiPhonetic: { "araya": "อา-ระ-ยา", "system": "ซิส-เต็ม", "ready": "เรด-ดี้", "offline": "ออฟ-ไลน์", "error": "เออ-เร่อ", "ok": "โอ-เค", "slop": "สล็อป" }
    };

    // Consonant/Vowel fallback map if Windows has 0 Thai TTS voices installed
    this.consMap = {
      "ก":"k","ข":"kh","ฃ":"kh","ค":"kh","ฅ":"kh","ฆ":"kh","ง":"ng",
      "จ":"j","ฉ":"ch","ช":"ch","ซ":"s","ฌ":"ch","ญ":"y",
      "ฎ":"d","ฏ":"t","ฐ":"th","ฑ":"th","ฒ":"th","ณ":"n",
      "ด":"d","ต":"t","ถ":"th","ท":"th","ธ":"th","น":"n",
      "บ":"b","ป":"p","ผ":"ph","ฝ":"f","พ":"ph","ฟ":"f","ภ":"ph","ม":"m",
      "ย":"y","ร":"r","ล":"l","ว":"w","ศ":"s","ษ":"s","ส":"s","ห":"h","ฬ":"l","อ":"o","ฮ":"h"
    };
    this.vowelMap = {
      "ะ":"a","ั":"a","า":"aa","ำ":"am","ิ":"i","ี":"ee","ึ":"ue","ื":"ue",
      "ุ":"u","ู":"oo","เ":"e","แ":"ae","โ":"o","ใ":"ai","ไ":"ai","ฤ":"rue","ๅ":"aa"
    };

    this._initVoiceRanker();
    this._bindOneShotUnlock();
  }

  _initVoiceRanker() {
    const rankVoices = () => {
      const voices = this.synth ? this.synth.getVoices() : [];
      if (!voices.length) return;

      // Rank Thai voices (localService gets +160 priority)
      const thCandidates = voices
        .filter(v => /th(-|_)?TH/i.test(v.lang))
        .map(v => ({
          v,
          score: (v.localService ? 160 : 0) + (/Premwadee|Niwat|Pattara|Natural/i.test(v.name) ? 40 : 10)
        }))
        .sort((a, b) => b.score - a.score);

      this.thaiVoice = thCandidates.length ? thCandidates[0].v : null;

      // Rank English voices
      const enCandidates = voices
        .filter(v => /^en(-|_)/i.test(v.lang))
        .map(v => ({
          v,
          score: (v.localService ? 120 : 0) + (/Aria|Jenny|Zira|Samantha|Natural/i.test(v.name) ? 40 : 10)
        }))
        .sort((a, b) => b.score - a.score);

      this.engVoice = enCandidates.length ? enCandidates[0].v : voices[0];
    };

    rankVoices();
    if (this.synth && typeof this.synth.onvoiceschanged !== "undefined") {
      this.synth.onvoiceschanged = rankVoices;
    }
  }

  _bindOneShotUnlock() {
    let unlocked = false;
    const detach = () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
    const unlock = () => {
      if (unlocked) { detach(); return; }
      unlocked = true;
      if (this.synth) {
        const s = new SpeechSynthesisUtterance("");
        s.volume = 0;
        this.synth.speak(s);
      }
      detach();
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
  }

  setPreset(name) {
    const map = {
      normal:    { baseRate: 1.02, basePitch: 1.08, baseVol: 0.96 },
      energetic: { baseRate: 1.14, basePitch: 1.18, baseVol: 1.00 },
      calm:      { baseRate: 0.90, basePitch: 0.98, baseVol: 0.92 },
      jrpg:      { baseRate: 1.08, basePitch: 1.22, baseVol: 0.98 }
    };
    if (map[name]) this.preset = map[name];
  }

  // Stage 2: Single-Pass Thai Sanitizer (called strictly ONCE per utterance)
  sanitizeThaiForTTS(rawText) {
    let text = String(rawText || "").trim();
    if (!text) return "";

    // 1. Strip markdown/code brackets & URLs
    text = text.replace(/https?:\/\/\S+/g, " ลิงก์ ").replace(/[*#_`~>\[\](){}]/g, " ");

    // 2. Convert numbers to Thai words
    text = text.replace(/(\d+)%/g, (_, n) => this._numberToThai(n) + " เปอร์เซ็นต์");
    text = text.replace(/\b\d+\b/g, m => this._numberToThai(m));

    // 3. Expand Abbreviations
    const abbrs = this.dict.abbreviations || {};
    for (const [k, v] of Object.entries(abbrs)) {
      const rx = new RegExp(`\\b${k}\\b`, "gi");
      text = text.replace(rx, ` ${v} `);
    }

    // 4. Vault Locking for phoneticDict (longest first) using Private Use Area tokens
    const vault = [];
    const pDict = this.dict.phoneticDict || {};
    const sortedKeys = Object.keys(pDict).sort((a, b) => b.length - a.length);
    for (const key of sortedKeys) {
      if (text.includes(key)) {
        const token = `\uE000${vault.length}\uE001`;
        vault.push(pDict[key]);
        text = text.split(key).join(token);
      }
    }

    // 5. Preserve Initial-R words
    const keepR = this.dict.preserveInitialR || [];
    for (const word of keepR) {
      if (text.includes(word)) {
        const token = `\uE000${vault.length}\uE001`;
        vault.push(word);
        text = text.split(word).join(token);
      }
    }

    // 6. Silent Karan Removal & Double-R Simplification
    text = text.replace(/[ก-ฮ][ิุ]?์/g, "");
    text = text.replace(/รร/g, "ัน");

    // 7. Unlock Vault
    text = text.replace(/\uE000(\d+)\uE001/g, (_, idx) => vault[Number(idx)] || "");

    return text.replace(/\s+/g, " ").trim();
  }

  _numberToThai(numStr) {
    const digits = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
    const n = parseInt(numStr, 10);
    if (isNaN(n)) return numStr;
    if (n === 0) return digits[0];
    if (n < 10) return digits[n];
    if (n === 10) return "สิบ";
    if (n === 11) return "สิบเอ็ด";
    if (n < 20) return "สิบ" + digits[n % 10];
    if (n < 100) {
      const tens = Math.floor(n / 10);
      const ones = n % 10;
      const tenWord = tens === 2 ? "ยี่สิบ" : digits[tens] + "สิบ";
      const oneWord = ones === 0 ? "" : (ones === 1 ? "เอ็ด" : digits[ones]);
      return tenWord + oneWord;
    }
    return numStr.split("").map(d => digits[Number(d)] || d).join(" ");
  }

  // Stage 3: Clause Slicer (<= 44 chars, merge tail <= 14 chars, split Thai vs English segments)
  buildUniversalPhrases(cleanText) {
    // Split Thai chunks from English chunks so each language routes cleanly
    const langChunks = cleanText.match(/[\u0E00-\u0E7F\s.,!?-]+|[A-Za-z0-9\s.,!?'"-]+/g) || [];
    const phrases = [];

    for (const chunk of langChunks) {
      const trimmed = chunk.trim();
      if (!trimmed) continue;

      if (trimmed.length <= 44) {
        phrases.push(trimmed);
      } else {
        const words = trimmed.split(" ");
        let buf = "";
        for (const w of words) {
          if ((buf + " " + w).trim().length > 44) {
            if (buf) phrases.push(buf.trim());
            buf = w;
          } else {
            buf = (buf + " " + w).trim();
          }
        }
        if (buf) {
          if (buf.length <= 14 && phrases.length > 0) {
            phrases[phrases.length - 1] += " " + buf;
          } else {
            phrases.push(buf.trim());
          }
        }
      }
    }
    return phrases;
  }

  // Fallback for 0-Thai-Voice machines: prevents EN voice from spelling Thai letters one-by-one
  _thaiToSpokenPhonetics(thaiStr) {
    let out = thaiStr;
    const eDict = this.dict.engToThaiPhonetic || {};
    // Reverse lookup or transliterate
    let w = out.replace(/[่้๊๋็]/g, "");
    let res = "";
    for (let i = 0; i < w.length; i++) {
      const ch = w[i];
      if (this.consMap[ch]) {
        res += this.consMap[ch];
        const next = w[i + 1];
        if (next && this.consMap[next]) res += "a";
      } else if (this.vowelMap[ch]) {
        res += this.vowelMap[ch];
      } else if (ch === " " || ch === "-") {
        res += " ";
      }
    }
    return res.replace(/\s+/g, " ").trim() || "ka";
  }

  // Public Entrypoint: Sanitizes -> Packs into TB2\0 Binary Stream -> Plays Frame-by-Frame
  speak(rawText, options = {}) {
    this.stop();
    const sanitized = this.sanitizeThaiForTTS(rawText);
    if (!sanitized) return;

    const phrases = this.buildUniversalPhrases(sanitized);
    if (!phrases.length) return;

    if (window.ThaiBinaryCodec) {
      this.activeBinaryStream = window.ThaiBinaryCodec.packStream(phrases, Boolean(options.urgent));
    } else {
      this._fallbackQueue = phrases;
    }

    this.isSpeaking = true;
    this.playbackTimer = setTimeout(() => this.speakFrameAt(0), 50);
  }

  // Stage 4 & 5: O(1) RX Receiver + Dynamic Voice-State Playback Loop
  speakFrameAt(index) {
    if (!this.isSpeaking || !this.synth) return;

    let frame = null;
    if (this.activeBinaryStream && window.ThaiBinaryCodec) {
      frame = window.ThaiBinaryCodec.receiveBinaryVoiceFrame(this.activeBinaryStream, index);
    } else if (this._fallbackQueue && index < this._fallbackQueue.length) {
      const txt = this._fallbackQueue[index];
      frame = {
        index,
        total: this._fallbackQueue.length,
        isThai: /[\u0E00-\u0E7F]/.test(txt),
        isFinal: index === this._fallbackQueue.length - 1,
        pauseAfterMs: 100,
        pitchDelta: 0,
        rateDelta: 0,
        volume: 1,
        text: txt
      };
    }

    if (!frame) {
      this.stop();
      return;
    }

    let speakText = frame.text;
    let useThai = frame.isThai;

    // Dual-Route Selection:
    // Route A: Machine has Thai Voice -> speak Thai directly
    // Route B: Machine has 0 Thai Voices -> translate EN words or transliterate Thai so EN voice speaks smoothly
    if (useThai && !this.thaiVoice) {
      speakText = this._thaiToSpokenPhonetics(speakText);
      useThai = false;
    } else if (!useThai && this.thaiVoice && !this.engVoice) {
      const eMap = this.dict.engToThaiPhonetic || {};
      speakText = speakText.toLowerCase().split(/\s+/).map(w => eMap[w] || w).join(" ");
      useThai = true;
    }

    const utter = new SpeechSynthesisUtterance(speakText);
    this.activeUtterance = utter;

    if (useThai && this.thaiVoice) {
      utter.voice = this.thaiVoice;
      utter.lang = "th-TH";
    } else {
      if (this.engVoice) utter.voice = this.engVoice;
      utter.lang = "en-US";
    }

    utter.rate = Math.max(0.5, Math.min(2.0, this.preset.baseRate + frame.rateDelta));
    utter.pitch = Math.max(0.5, Math.min(2.0, this.preset.basePitch + frame.pitchDelta));
    utter.volume = Math.max(0.1, Math.min(1.0, this.preset.baseVol * frame.volume));

    const nextStep = () => {
      this.activeUtterance = null;
      if (frame.isFinal || index + 1 >= frame.total) {
        this.stop();
      } else {
        this.playbackTimer = setTimeout(() => this.speakFrameAt(index + 1), frame.pauseAfterMs);
      }
    };

    utter.onend = nextStep;
    utter.onerror = nextStep;

    this.synth.speak(utter);
  }

  stop() {
    this.isSpeaking = false;
    if (this.playbackTimer) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
    this.activeUtterance = null;
    this.activeBinaryStream = null;
    this._fallbackQueue = null;
    if (this.synth && (this.synth.speaking || this.synth.pending)) {
      this.synth.cancel();
    }
  }
}

window.ArayaSecretaryVoice = ArayaSecretaryVoice;
window.arayaVoice = new ArayaSecretaryVoice();
