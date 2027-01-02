import type { en } from './strings.ts';

export const S: Partial<typeof en> = {
  sectionDisk: '디스크에 저장',
  sectionMemory: '메모리에만(재시작하면 지워짐)',
  nukeAll: '모든 데이터 비우기',
  clear: '지우기',
  dangerTitle: (label: string) => `위험한 작업: ${label}`,
  dangerBody: (note: string) => `${note}\n\n되돌릴 수 없습니다. 지우시겠습니까?`,
  clearTitle: (label: string) => `"${label}"을(를) 지우시겠습니까?`,
  cleared: '지웠습니다',
  clearFailed: (err: string) => '지우지 못했습니다: ' + err,
  nukeBody: '다른 페이지의 데이터를 포함해 아래에 나온 모든 데이터를 지웁니다. 이 작업은 되돌릴 수 없습니다.',
  partialFailed: (keys: string) => '일부 실패: ' + keys,
  nukedAll: (count: number) => `모두 비웠습니다(${count}개 항목)`,
  nukeFailed: (err: string) => '비우기 실패: ' + err,
  noList: '(서버에 저장소 목록이 마운트되어 있지 않음)',
  empty: '이 페이지에는 저장 항목이 없습니다',
  loadFailed: (err: string) => '저장소 목록을 불러오지 못했습니다: ' + err,
  loading: '불러오는 중…',
};
