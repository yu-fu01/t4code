#!/usr/bin/env node
import { runRelayCli } from "./cli.ts";

await runRelayCli(process.argv.slice(2));
