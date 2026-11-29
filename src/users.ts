import type { UserDoc } from './db.js';

/** What the API ever reveals about a user: never the password hash or the avatar bytes. */
export function publicUser(user: UserDoc) {
  return {
    id: user._id.toHexString(),
    email: user.email,
    username: user.username,
    hasAvatar: Boolean(user.avatar),
  };
}

export type PublicUser = ReturnType<typeof publicUser>;
