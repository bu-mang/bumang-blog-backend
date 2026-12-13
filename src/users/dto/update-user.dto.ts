import { PartialType, PickType } from '@nestjs/swagger';
import { CreateUserDto } from './create-user.dto';

// 본인이 고칠 수 있는 칸만 적는다. CreateUserDto를 통째로 받으면 role로 스스로 host가 되고,
// password는 해시 없이 저장된다. 여기에 없는 칸은 ValidationPipe(whitelist)가 버린다.
export class UpdateUserDto extends PartialType(
  PickType(CreateUserDto, ['nickname', 'email'] as const),
) {}
