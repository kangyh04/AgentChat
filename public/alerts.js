// 알림 소리: AI가 모두 멈춘 때를 가려내는 계산과 소리 내기.

export const QUIET_MS = 5000;
const BUSY = ['running', 'queued'];
const NOTES = { stopped: [660, 880], failed: [330, 220] }; // Hz
const VOLUME = 0.15;
const NOTE_S = 0.2;
const RAMP_S = 0.02;
const CLOSE_MS = 1000;

// 실행기 상태 목록을 받는 함수를 돌려준다. 돌던 AI가 모두 멈추고 QUIET_MS 동안 다시 돌지 않으면 onStop을 한 번 부른다.
export function stopWatcher(onStop) {
  let ran = false;
  let timer;
  return (states) => {
    if (states.some((s) => BUSY.includes(s))) {
      ran = true;
      clearTimeout(timer);
    } else if (ran) {
      ran = false;
      timer = setTimeout(onStop, QUIET_MS);
    }
  };
}

// 짧은 음 둘을 잇는다. 음마다 음량을 0에서 올리고 0으로 내려 딸깍 소리를 막는다.
export function playSound(kind) {
  const ctx = new AudioContext();
  NOTES[kind].forEach((frequency, i) => {
    const start = ctx.currentTime + i * NOTE_S;
    const end = start + NOTE_S;
    const osc = new OscillatorNode(ctx, { frequency });
    const gain = new GainNode(ctx, { gain: 0 });
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(VOLUME, start + RAMP_S);
    gain.gain.linearRampToValueAtTime(0, end);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(end);
  });
  // 브라우저가 소리를 막아 멈춰 있어도 닫는다. 두면 나중에 풀릴 때 밀린 소리가 몰려 난다.
  setTimeout(() => ctx.close(), CLOSE_MS);
}
