import { hash } from "@node-rs/argon2";

export const validOwnerPassword = (value: string) =>
  value.length >= 12 && value.length <= 1024;

export function hashOwnerPassword(value: string) {
  return hash(value, {
    algorithm: 2,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
}
