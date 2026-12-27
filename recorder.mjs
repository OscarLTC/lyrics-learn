const problems = {
  NotAllowedError: 'Allow microphone access in your browser to record yourself.',
  NotFoundError: 'No microphone was found.',
  NotReadableError: 'The microphone is being used by another app.',
};

/** Record from the microphone until `stop` returns the audio or `cancel` discards it. */
export async function startRecording() {
  if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
    throw new Error('Recording needs a current browser and a secure address (HTTPS or localhost).');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  } catch (error) {
    throw new Error(problems[error.name] ?? 'Could not start the microphone.', { cause: error });
  }
  const release = () => stream.getTracks().forEach((track) => track.stop());
  try {
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.addEventListener('dataavailable', ({ data }) => chunks.push(data));
    // The recorder also stops by itself if the microphone is unplugged.
    const stopped = new Promise((resolve) => { recorder.addEventListener('stop', resolve); });
    const end = () => {
      if (recorder.state !== 'inactive') recorder.stop();
      release();
    };
    recorder.start();
    return {
      async stop() {
        end();
        await stopped;
        return new Blob(chunks, { type: recorder.mimeType });
      },
      cancel: end,
    };
  } catch (error) {
    release();
    throw new Error('Could not start the microphone.', { cause: error });
  }
}
