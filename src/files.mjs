// 첨부 파일 저장소: <data>/files/<id>/<정리한 원래 이름>. 확장자를 남긴다(Claude Read가 확장자로 형식을 가린다).
import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const FILE_LIMIT = 25 * 1024 * 1024;
export const MAX_FILES = 10;
export const FILE_ID_RE = /^[0-9a-f]{24}$/;
const NAME_LIMIT = 120;
// Windows는 확장자가 붙어도(NUL.txt) 이 이름들을 장치로 읽는다.
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

export const newFileId = () => randomBytes(12).toString('hex');
export const filesDir = (dataDir) => join(dataDir, 'files');
export const filePath = (dataDir, f) => join(dataDir, 'files', f.id, f.name);

export function cleanFileName(raw) {
  let name = raw.replace(/[\\/<>:"|?*\x00-\x1f\x7f]/g, '').replace(/^[. ]+|[. ]+$/g, '');
  if (!name) return 'file';
  if (RESERVED_RE.test(name)) name = `_${name}`;
  const chars = [...name]; // 서로게이트 쌍을 자르지 않게 코드 포인트로 센다
  if (chars.length <= NAME_LIMIT) return name;
  const ext = [...extname(name)];
  if (ext.length >= NAME_LIMIT) return chars.slice(0, NAME_LIMIT).join('');
  return chars.slice(0, NAME_LIMIT - ext.length).join('') + ext.join('');
}

// 저장소의 파일 정보 {id, name, size}. 형식이 틀리거나 없으면 null.
export function findFile(dataDir, id) {
  if (typeof id !== 'string' || !FILE_ID_RE.test(id)) return null;
  const dir = join(dataDir, 'files', id);
  if (!existsSync(dir)) return null;
  const [name] = readdirSync(dir);
  if (name === undefined) return null;
  return { id, name, size: statSync(join(dir, name)).size };
}
