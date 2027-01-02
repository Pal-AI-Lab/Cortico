import type { en } from './strings.ts';

export const ko: Partial<typeof en> = {
  memory: '기억',
  cognitionTitle: '백그라운드 사고',
  cognitionDesc: 'World가 백그라운드 사고를 요청하고 결과를 받을 수 있게 합니다. 한 번에 하나씩 처리하며 전면은 계속 움직입니다. 비용과 사용량은 “백그라운드 사고” session에 기록됩니다.',
  cognitionEnabled: 'World의 백그라운드 사고 요청 허용',
  cognitionEnabledDesc: '켜면 World가 봇에게 생각할 일(예: Minecraft 설계도)을 맡길 수 있습니다. 기본 모델을 쓰며 도구는 최대 8라운드, 전체 15분까지입니다. 끄면 World에 이 기능이 보이지 않고 각자의 대체 방법을 씁니다. 바로 적용됩니다.',
  dreamSession: '꿈(인계 후 정리)',
  cognitionSession: '백그라운드 사고(World의 요청)',
};
