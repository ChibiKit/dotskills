/** Print configuration without running an unguarded host. */
import { readFileSync } from "node:fs";
import { buildIsolatedLaunch } from "../lib/cli-isolation.mjs";
import { parseOptions } from "./context.mjs";

export function worker(args) {
  const list = {type:"string", multiple:true};
  const {values} = parseOptions({args:args[0] === "config" ? args.slice(1) : args, options:{
    guards:{type:"string"},host:{type:"string"},profile:{type:"string"},server:list,skill:list,
  }});
  const guards = values.guards === undefined ? undefined : JSON.parse(readFileSync(values.guards,"utf8"));
  console.log(JSON.stringify(buildIsolatedLaunch({...values,guards,servers:values.server,skills:values.skill})));
  return 0;
}
