// Modular AI Script & Screenplay Generator (Single-Speaker Solo & Multi-Speaker Cast)
const { VOICE_ROSTER } = require('../engines');

const TONE_TAGS = {
  energetic: '[excited]',
  intimate: '[whisper]',
  dramatic: '[serious]',
  conversational: ''
};

function pickVoices(requestedVoiceIds, speakerMode = 'multi', count = 2) {
  const rosterIds = VOICE_ROSTER.map((v) => v.id);
  const chosen = Array.isArray(requestedVoiceIds) && requestedVoiceIds.length
    ? requestedVoiceIds.filter((id) => rosterIds.includes(id))
    : [];

  if (speakerMode === 'solo') {
    const primaryId = chosen[0] || VOICE_ROSTER[0].id;
    const primaryVoice = VOICE_ROSTER.find((v) => v.id === primaryId) || VOICE_ROSTER[0];
    return [primaryVoice];
  }

  if (!chosen.length) {
    return VOICE_ROSTER.slice(0, Math.min(count, VOICE_ROSTER.length));
  }

  return chosen.map((id) => VOICE_ROSTER.find((v) => v.id === id) || VOICE_ROSTER[0]);
}

function splitTopic(topic) {
  const cleaned = String(topic || '').trim().replace(/\s+/g, ' ');
  return cleaned || 'a bold new creative idea';
}

function buildLocalScreenplay({ prompt, format = 'podcast', tone = 'conversational', lines = 4, speakerMode = 'multi', voices }) {
  const topic = splitTopic(prompt);
  const tag = TONE_TAGS[tone] || '';
  const targetLines = Math.min(10, Math.max(1, Number(lines) || 4));
  const v1 = voices[0];
  const v2 = voices[1] || voices[0];

  if (speakerMode === 'solo') {
    const soloBanks = {
      podcast: [
        `${tag ? tag + ' ' : ''}Welcome in. Today we are unpacking ${topic}. [pause 1.0s] Here is what most creators miss at first.`,
        `When you look closely at ${topic}, consistency and clear voice direction matter more than complicated gear.`,
        `[serious] Do not wait for perfection before you publish. [pause 1.0s] Ship a sharp take and refine it.`,
        `[excited] That is how real momentum starts—one clear script and one confident voice at a time.`
      ],
      ad: [
        `${tag ? tag + ' ' : ''}Ready to upgrade how you produce ${topic}? [pause 0.8s] Keep your workflow fast and focused.`,
        `Shape your pacing, add natural pauses, and export clean studio audio without wasting credits.`,
        `Try it on your next release and hear the difference immediately.`
      ],
      story: [
        `[whisper] The room went quiet just before ${topic} changed everything.`,
        `Every detail was in place, waiting for the right moment to unfold.`,
        `[serious] Some moments ask you to lean in closer. [pause 1.5s] This is one of them.`
      ],
      sketch: [
        `${tag ? tag + ' ' : ''}Note to self: before hitting record on ${topic}, check the mic and own the room.`,
        `[excited] Energy up, delivery crisp, zero hesitation!`,
        `[pause 0.8s] Clean take. Let us roll.`
      ]
    };

    const bank = soloBanks[format] || soloBanks.podcast;
    const output = [];
    for (let i = 0; i < targetLines; i++) {
      output.push({
        voice: v1.id,
        text: bank[i % bank.length]
      });
    }
    return output;
  }

  const multiTemplates = {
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

  const bank = multiTemplates[format] || multiTemplates.podcast;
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

async function generateScript({ prompt, format, tone, lines, speakerMode = 'multi', voiceIds }) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Script prompt is required.');
  }

  const mode = speakerMode === 'solo' ? 'solo' : 'multi';
  const voices = pickVoices(voiceIds, mode, 2);

  const llmEndpoint = process.env.SCRIPT_LLM_ENDPOINT;
  const llmKey = process.env.SCRIPT_LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (llmEndpoint && llmKey) {
    try {
      const voiceListText = VOICE_ROSTER.map((v) => `${v.id} (${v.name})`).join(', ');
      const modeInstruction = mode === 'solo'
        ? `Use ONLY ONE single speaker voice (${voices[0].id}) across every line.`
        : `Use multiple voices from: ${voiceListText}.`;
      const sysPrompt = `You write scripts as JSON only: {"blocks":[{"voice":"voice-id","text":"..."}]}. ${modeInstruction} Use tags like [excited], [whisper], [serious], [pause 1.0s] naturally when helpful.`;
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
            { role: 'user', content: `Mode: ${mode}. Format: ${format}. Tone: ${tone}. Target lines: ${lines}. Prompt: ${cleanPrompt}` }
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
                voice: mode === 'solo'
                  ? voices[0].id
                  : (VOICE_ROSTER.some((v) => v.id === b.voice) ? b.voice : voices[0].id),
                text: String(b.text || '').trim()
              }))
              .filter((b) => b.text.length > 0);
          }
        }
      }
    } catch (_) {}
  }

  return buildLocalScreenplay({ prompt: cleanPrompt, format, tone, lines, speakerMode: mode, voices });
}

module.exports = {
  generateScript
};
