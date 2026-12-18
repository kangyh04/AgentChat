// 가짜 폴더 선택 창: 받은 시작 폴더를 $FAKE_PICK_LOG에 한 줄로 남기고 $FAKE_PICK 값대로 끝난다.
//   ok: $FAKE_PICK_PATH를 stdout에 쓴다 / cancel: 아무것도 쓰지 않는다 / fail: stderr에 쓰고 3으로 끝난다
//   wait: $FAKE_PICK_RELEASE 파일이 생길 때까지(최대 WAIT_MS) 기다린 뒤 ok처럼 끝난다. 못 기다리면 4로 끝난다
import { appendFileSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

// 서버가 동시 요청을 막지 못해도 시험이 멈추지 않고 실패하게 한다.
const WAIT_MS = 5000;

appendFileSync(process.env.FAKE_PICK_LOG, `${JSON.stringify({ initial: process.env.AGENTCHAT_PICK_INITIAL })}\n`);
const mode = process.env.FAKE_PICK;
if (mode === 'wait') {
  const until = Date.now() + WAIT_MS;
  while (!existsSync(process.env.FAKE_PICK_RELEASE)) {
    if (Date.now() > until) {
      process.stderr.write('해제 파일을 기다리다 끝남');
      process.exit(4);
    }
    await sleep(20);
  }
}
if (mode === 'fail') {
  process.stderr.write('창을 띄우지 못함');
  process.exit(3);
}
if (mode === 'ok' || mode === 'wait') process.stdout.write(process.env.FAKE_PICK_PATH);
