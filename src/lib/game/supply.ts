/**
 * 학생 화면의 보급 상자 버튼 상태.
 * 서버가 열 수 있다고 알려 주면(eligible) 일반 보급 설정이 꺼져 있어도 버튼을 보여 준다.
 * (선생님이 보낸 보급권, 대결할 친구가 없는 마지막 학생 등은 설정과 상관없이 열린다)
 */
export interface SupplyButtonState {
  /** 버튼을 화면에 그릴지 */
  show: boolean;
  /** 눌러서 열 수 있는지 */
  enabled: boolean;
  /** 아직 못 여는 이유를 안내할지 (일반 보급이 켜져 있고 남은 횟수가 있을 때만) */
  showWaitHint: boolean;
}

export function supplyButtonState(
  settings: { supplyEnabled?: boolean | null },
  supply: { eligible?: boolean | null; remaining?: number | null } | null | undefined,
): SupplyButtonState {
  const eligible = !!supply?.eligible;
  const enabledSetting = !!settings.supplyEnabled;
  const remaining = Number(supply?.remaining ?? 0);
  return {
    show: enabledSetting || eligible,
    enabled: eligible,
    showWaitHint: enabledSetting && !eligible && Number.isFinite(remaining) && remaining > 0,
  };
}
