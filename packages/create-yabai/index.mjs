#!/usr/bin/env node
import { runCLI } from 'yabai/cli'
process.exitCode = await runCLI(['init', ...process.argv.slice(2)])
