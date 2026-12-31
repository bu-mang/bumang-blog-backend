import { RolesEnum } from 'src/users/const/roles.const';

export function canReadPost(
  postReadPermission: RolesEnum | null,
  userRole?: RolesEnum | null,
): boolean {
  // 일부 컬럼만 조회할 때 빠진 권한 값은 공개로 간주하지 않는다.
  if (postReadPermission === null) {
    return true;
  }

  // 비로그인 사용자는 권한이 필요한 포스트 읽기 불가
  if (!userRole) {
    return false;
  }

  // 역할 계층 구조: 높은 숫자 = 높은 권한
  const roleHierarchy = {
    [RolesEnum.HOST]: 3,
    [RolesEnum.MEMBER]: 2,
    [RolesEnum.GUEST]: 1,
  };

  // 사용자의 티어가 포스트 권한의 티어보다 크거나 같으면 읽기 가능
  return roleHierarchy[userRole] >= roleHierarchy[postReadPermission];
}
