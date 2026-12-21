#!/usr/bin/env node
import { runCLI } from 'yabai/dist/cli.js'
process.exitCode = await runCLI(['init', ...process.argv.slice(2)])
