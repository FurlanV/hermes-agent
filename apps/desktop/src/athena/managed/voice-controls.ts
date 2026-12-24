/**
 * The voice controls of the message box and the chat, each under its feature row (F36 slice 11). F02 switched voice
 * off (S60 to S63) in Settings, the config keys and the live-voice route; these entries cover the controls:
 * - `composer:voice-chat`, `composer:wake-word` (S60);
 * - `composer:dictation` (S61): the microphone. An Athena release ships no speech-to-text engine, so it is off with
 *   the row; turning S61 on brings the control back, not an engine;
 * - `composer:spoken-replies` (S63) and `message-action:read-aloud` (S62, S63), for the same reason on the way out.
 */

import { computed } from 'nanostores'

import { $autoSpeakReplies as $storedAutoSpeakReplies } from '@/store/voice-prefs'

import { $featureFilter, useFeatureFilter } from './features'

export interface VoiceControls {
  dictation: boolean
  spokenReplies: boolean
  voiceChat: boolean
  wakeWord: boolean
}

export function useVoiceControls(): VoiceControls {
  const allowed = useFeatureFilter()

  return {
    dictation: allowed('composer:dictation'),
    spokenReplies: allowed('composer:spoken-replies'),
    voiceChat: allowed('composer:voice-chat'),
    wakeWord: allowed('composer:wake-word')
  }
}

/**
 * "Read replies aloud" as it applies now. The choice is kept on this computer, not in the managed config, so one made
 * before the row went off would go on speaking with no control left to stop it. The stored choice is not touched.
 */
export const $autoSpeakReplies = computed(
  [$storedAutoSpeakReplies, $featureFilter],
  (stored, allowed) => stored && allowed('composer:spoken-replies')
)
