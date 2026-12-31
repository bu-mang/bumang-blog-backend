import type { CurrentUserDto } from 'src/common/dto/current-user.dto';
import { In } from 'typeorm';
import { allowedLevels } from './postVisibility';

// 인접 글은 목록 접근과 함께 본문도 열 수 있는 경우로 한정한다.
export const getPermissionCondition = (currentUser: CurrentUserDto | null) => ({
  postAccess: { body: In([...allowedLevels(currentUser?.role)]) },
});
