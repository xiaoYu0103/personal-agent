import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const home = resolve(process.env.BRAIN_HOME || join(homedir(), '.personal-agent'))
export const vault = resolve(process.env.BRAIN_VAULT || join(home, 'brain'))
export const endpoint = join(home, 'host.json')
