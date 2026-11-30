// Modular AI Script & Multi-Speaker Screenplay Generator
// Supports optional external OpenAI-compatible chat endpoint or deterministic studio drafting
const { VOICE_ROSTER } = require('../engines');

const TONE_TAGS = {
  energetic: '[excited]',
  intimate: '[whisper]',
  dramatic: '[serious]',
  conversational: ''
};

function pickVoices(requestedVoiceIds, count = 2) {
  const rosterIds = VOICE_ROSTER.map((v) => v.id);
  const chosen = Array.isArray(requestedVoiceIds) && requestedVoiceIds.length
    ? requestedVoiceIds.filter((id) => rosterIds.includes(id))
    : [];

  if (!chosen.length) {
    return VOICE_ROSTER.slice(0, Math.min(count, VOICE_ROSTER.length));
  }

  return chosen.map((id) => VOICE_ROSTER.find((v) => v.id === id) || VOICE_ROSTER[0]);
}

function splitSentences(topic) {
  const cleaned = String(topic || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return ['a bold new creative idea'];
  return cleaned;
}

function buildLocalScreenplay({ prompt, format = 'podcast', tone = 'conversational', lines = 4, voices }) {
  const topic = splitSentences(prompt);
  const tag = TONE_TAGS[tone] || '';
  const targetLines = Math.min(10, Math.max(2, Number(lines) || 4));
  const v1 = voices[0];
  const v2 = voices[1] || voices[0];

  const templates = {
    podcast: [
      { voice: v1.id, text: `${tag ? tag + ' ' : ''}Welcome back to the show. Today we are diving straight into ${topic}. [pause 1.0s] Let us break down why this matters right now.` },
      { voice: v2.id, text: `What stands out most to me about ${topic} is how fast things are shifting for independent creators.` },
      { voice: v1.id, text: `[serious] Most people wait for permission or expensive studios before they start shipping. [pause 1.0s] That mindset is already outdated.` },
      { voice: v2.id, text: `[excited] Exactly! When you have the right tools in your hands, speed and authenticity win every single time.` }
    ],
    ad: [
      { voice: v1.id, text: `${tag ? tag + ' ' : ''}Tired of slow workflows and expiring credits? [pause 1.0s] Meet a smarter way to produce ${topic}.` },
      { voice: v2.id, text: `[excited] Multi-speaker voices, instant pacing tags, and full control—built for creators moving at real speed.` },
      { voice: v1.id, text: `Start your next ${topic} project today and keep every credit rolling forward.` }
    ],
    story: [
      { voice: v1.id, text: `[whisper] Late at night, when the city finally went quiet, ${topic} began to take shape.` },
      { voice: v2.id, text: `You told me nobody would listen when we started. Look where we are standing now.` },
      { voice: v1.id, text: `[serious] Every journey starts with one honest line. [pause 1.5s] Now tell me what happens next.` }
    ],
    sketch: [
      { voice: v1.id, text: `${tag ? tag + ' ' : ''}Quick check before we hit record—did you actually test ${topic} or just guess?` },
      { voice: v2.id, text: `[excited] I tested it live! Twice! And it worked on the very first run.` },
      { voice: v1.id, text: `[pause 1.0s] Okay, I am impressed. Roll the tape.` }
    ]
  };

  const bank = templates[format] || templates.podcast;
  const output = [];
  for (let i = 0; i < targetLines; i++) {
    const base = bank[i % bank.length];
    const speaker = voices[i % voices.length] || VOICE_ROSTER[0];
    output.push({
      voice: i < bank.length ? base.voice : speaker.id,
      text: base.text
    });
  }
  return output;
}

async function generateScript({ prompt, format, tone, lines, voiceIds }) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Script prompt is required.');
  }

  const voices = pickVoices(voiceIds, 2);

  // Optional Stage 2 / LLM hook if configured via environment variables
  const llmEndpoint = process.env.SCRIPT_LLM_ENDPOINT;
  const llmKey = process.env.SCRIPT_LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (llmEndpoint && llmKey) {
    try {
      const voiceListText = VOICE_ROSTER.map((v) => `${v.id} (${v.name})`).join(', ');
      const sysPrompt = `You write multi-speaker scripts as JSON only: {"blocks":[{"voice":"voice-id","text":"..."}]}. Available voices: ${voiceListText}. Use tags like [excited], [whisper], [serious], [pause 1.0s] naturally when helpful.`;
      const res = await fetch(`${llmEndpoint.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llmKey}`
        },
        body: JSON.stringify({
          model: process.env.SCRIPT_LLM_MODEL || 'gpt-4o-mini',
          temperature: 0.7,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: `Format: ${format}. Tone: ${tone}. Target lines: ${lines}. Prompt: ${cleanPrompt}` }
          ]
        })
      });

      if (res.ok) {
        const data = await res.json();
        const rawContent = data?.choices?.[0]?.message?.content || '';
        const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
            return parsed.blocks
              .map((b) => ({
                voice: VOICE_ROSTER.some((v) => v.id === b.voice) ? b.voice : voices[0].id,
                text: String(b.text || '').trim()
              }))
              .filter((b) => b.text.length > 0);
          }
        }
      }
    } catch (_) {
      // Fall back cleanly to local multi-speaker script builder
    }
  }

  return buildLocalScreenplay({ prompt: cleanPrompt, format, tone, lines, voices });
}

module.exports = {
  generateScript
};
