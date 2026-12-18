// PE 이미지의 Subsystem 필드 읽기·바꾸기. 근거: https://learn.microsoft.com/en-us/windows/win32/debug/pe-format
//   0x3C의 4바이트 = PE 서명("PE\0\0") 위치 → 서명 4바이트 → COFF 파일 헤더 20바이트 → Optional Header.
//   Optional Header 0바이트 Magic(0x20B = PE32+), 68바이트 Subsystem 2바이트(2 = WINDOWS_GUI, 3 = WINDOWS_CUI).
export const SUBSYSTEM_WINDOWS_GUI = 2;
export const SUBSYSTEM_WINDOWS_CUI = 3;
const PE_POINTER_OFFSET = 0x3c;
const COFF_HEADER_SIZE = 20;
const PE32_PLUS_MAGIC = 0x20b;
const SUBSYSTEM_OFFSET = 68;

export function subsystemOffset(image) {
  if (image.toString('latin1', 0, 2) !== 'MZ') throw new Error('MZ 서명이 없다');
  const pe = image.readUInt32LE(PE_POINTER_OFFSET);
  if (image.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error(`PE 서명이 없다(0x${pe.toString(16)})`);
  const optional = pe + 4 + COFF_HEADER_SIZE;
  const magic = image.readUInt16LE(optional);
  if (magic !== PE32_PLUS_MAGIC) throw new Error(`PE32+가 아니다(Magic 0x${magic.toString(16)})`);
  return optional + SUBSYSTEM_OFFSET;
}

// 지금 값이 from일 때만 to로 바꾼다(버퍼를 고친다).
export function setSubsystem(image, from, to) {
  const at = subsystemOffset(image);
  const now = image.readUInt16LE(at);
  if (now !== from) throw new Error(`Subsystem이 ${from}이 아니라 ${now}다`);
  image.writeUInt16LE(to, at);
}
