const express = require('express');
const fs = require('fs');
const path = require('path');
const { EdgeTTS } = require('node-edge-tts');

const app = express();
app.use(express.json());
app.use(express.static('public'));

const audioDir = path.join(__dirname, 'public', 'audio');
if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });

let userCredits = 5000;
let lastGeneratedText = '';
let freeRerollsLeft = 2;

const VOICE_MAP = {
  'kwame-deep': 'en-NG-AbeoNeural',
  'ama-warm': 'en-NG-EzinneNeural',
  'marcus-us': 'en-US-AndrewNeural',
  'claire-uk': 'en-GB-SoniaNeural'
};

app.post('/api/generate', async (req, res) => {
  const { text, voice } = req.body;
  if (!text || text.trim().length === 0) {
    return res.status(400).json({ error: 'Please enter some text first.' });
  }

  const charCount = text.length;
  const isReroll = text === lastGeneratedText && freeRerollsLeft > 0;

  if (isReroll) {
    freeRerollsLeft--;
  } else {
    if (userCredits < charCount) {
      return res.status(400).json({ error: 'Not enough rollover credits!' });
    }
    userCredits -= charCount;
    lastGeneratedText = text;
    freeRerollsLeft = 2;
  }

  try {
    const fileName = `voice_${Date.now()}.mp3`;
    const filePath = path.join(audioDir, fileName);
    const tts = new EdgeTTS({ voice: VOICE_MAP[voice] || 'en-NG-AbeoNeural' });

    await tts.ttsPromise(text, filePath);

    res.json({
      success: true,
      audioUrl: `/audio/${fileName}`,
      message: `Generated audio (${voice}) for ${charCount} characters.`,
      creditsRemaining: userCredits,
      freeRerollsLeft,
      wasFreeReroll: isReroll
    });
  } catch (err) {
    res.status(500).json({ error: 'Audio generation failed: ' + err.message });
  }
});

app.listen(3000, () => {
  console.log('NovaVoice Studio running at http://localhost:3000');
});
