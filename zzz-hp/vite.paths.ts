import { fileURLToPath, URL } from 'node:url'

export const frontendRoot = fileURLToPath(new URL('.', import.meta.url))
export const sharedSource = fileURLToPath(new URL('../zzz-hp-backend/src/shared', import.meta.url))
export const alias = {
  '@': fileURLToPath(new URL('./src', import.meta.url)),
  '@shared': sharedSource,
}
