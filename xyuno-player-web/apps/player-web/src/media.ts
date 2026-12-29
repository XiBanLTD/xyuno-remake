import { reactive } from 'vue';
import {
  app,
  report,
  setAudioListener,
  sendMessage,
  notify,
  sessionFor,
} from '../../../packages/web-shared/src/store';
import { OpusRecorder, StreamAudioPlayer } from '../../../packages/web-shared/src/services/audio';
import type { Session } from '../../../packages/contracts/types';
export const media = reactive({
  recording: false,
  preparing: false,
  playing: false,
  sessionId: '',
  seconds: 0,
});
const recorder = new OpusRecorder();
const output = new StreamAudioPlayer(
  (error) => {
    media.playing = false;
    notify(error);
  },
  (playing) => (media.playing = playing),
);
let timer: ReturnType<typeof setInterval> | undefined;
let recordingEpoch = 0;
let mutedConversation = '';
export function muteConversationAudio(id: string) {
  mutedConversation = id;
  if (id) stopSound();
}
setAudioListener((event) => {
  if (mutedConversation && app.currentSessionId === mutedConversation) return;
  output.handle(event as any);
});
export async function prepareSound() {
  try {
    await output.prepare();
  } catch (e) {
    report(e);
  }
}
export function stopSound() {
  output.stop();
  media.playing = false;
}
export async function toggleRecording(session: Session) {
  if (media.recording) {
    const epoch = recordingEpoch,
      target = sessionFor(media.sessionId);
    media.preparing = true;
    try {
      const data = await recorder.stop();
      if (epoch !== recordingEpoch) return;
      media.recording = false;
      clearInterval(timer);
      if (target?.audio) await output.prepare();
      if (epoch !== recordingEpoch) return;
      media.preparing = false;
      app.busy = false;
      app.busyLabel = '';
      if (target) await sendMessage(target, '', data);
    } catch (e) {
      if (epoch === recordingEpoch) {
        app.busy = false;
        media.recording = false;
        clearInterval(timer);
        report(e);
      }
    } finally {
      if (epoch === recordingEpoch) media.preparing = false;
    }
    return;
  }
  if (app.busy || media.preparing) return;
  if (!app.authenticated) {
    app.authOpen = true;
    return;
  }
  if (!app.capabilities.audio_input) {
    notify('当前服务尚未开放语音输入');
    return;
  }
  const epoch = ++recordingEpoch;
  media.preparing = true;
  media.sessionId = session.id;
  media.seconds = 0;
  app.busy = true;
  app.busyLabel = '正在录音';
  app.currentSessionId = session.id;
  try {
    await recorder.start(() => void finishRecording(session));
    if (epoch !== recordingEpoch) return;
    media.recording = true;
    timer = setInterval(() => media.seconds++, 1000);
  } catch (e) {
    if (epoch === recordingEpoch) {
      app.busy = false;
      app.busyLabel = '';
      report(e);
    }
  } finally {
    if (epoch === recordingEpoch) media.preparing = false;
  }
}
async function finishRecording(session: Session) {
  if (!media.recording) return;
  await toggleRecording(session);
}
export function cancelRecording() {
  if (!media.recording && !media.preparing) return;
  ++recordingEpoch;
  recorder.cancel();
  media.recording = false;
  media.preparing = false;
  app.busy = false;
  app.busyLabel = '';
  clearInterval(timer);
}
