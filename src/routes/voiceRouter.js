import express from "express";

import { transcribeVoice, VoiceError } from "../services/voiceTranscriptionService.js";
import { voiceRequestBinding } from "../utils/voiceBinding.js";

export function createVoiceRouter({ transcribe = transcribeVoice } = {}) {
  const router = express.Router();
  router.post("/transcribe", async (req, res) => {
    try {
      const body=req.body||{};
      // Existing My Day/legacy callers remain compatible. The new explicit
      // plain-dictation flow always sends a same-account binding and cannot
      // reach the adapter/reservation if the cookie switched profiles.
      if (Object.hasOwn(body,"expectedVoiceBinding") || Object.hasOwn(body,"voiceClient")) {
        const expected=voiceRequestBinding(req.owner);
        if(body.voiceClient!=="plain-dictation-v1"||!expected||body.expectedVoiceBinding!==expected)
          return res.status(409).json({code:"VOICE_IDENTITY_CHANGED",error:"Профилът за диктовката е променен. Обнови страницата."});
      }
      const result = await transcribe(body);
      res.json({ text: result.text, provider: result.provider });
    } catch (error) {
      if (error instanceof VoiceError) {
        return res.status(error.status).json({ error: error.message, code: error.code });
      }
      if (error?.status && error?.code) {
        return res.status(error.status).json({ error: error.message, code: error.code });
      }
      return res.status(502).json({ error: "Записът не можа да се разпознае.", code: "VOICE_FAILED" });
    }
  });
  return router;
}

export default createVoiceRouter;
