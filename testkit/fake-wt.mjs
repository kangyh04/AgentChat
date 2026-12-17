// 시험용 가짜 wt.exe. 받은 인자를 $FAKE_WT_OUT에 적는다.
import { writeFileSync } from 'node:fs';

writeFileSync(process.env.FAKE_WT_OUT, JSON.stringify(process.argv.slice(2)));
