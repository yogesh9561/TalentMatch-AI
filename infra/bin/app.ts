#!/usr/bin/env node
import { App, Tags } from "aws-cdk-lib";
import { TalentMatchStack } from "../lib/talentmatch-stack.ts";

const app = new App();
const ctx = (k: string) => app.node.tryGetContext(k);

const stack = new TalentMatchStack(app, ctx("stackName") ?? "TalentMatchAi", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "ap-south-1",
  },
  description: "TalentMatch AI - resume screening with Strands agents on Amazon Bedrock Nova",
  novaFastModel: ctx("novaFastModel"),
  novaSmartModel: ctx("novaSmartModel"),
  workerConcurrency: Number(ctx("workerConcurrency") ?? 5),
  githubTokenSecretArn: ctx("githubTokenSecretArn") || undefined,
  adminEmail: ctx("adminEmail") || undefined,
  adminUsername: ctx("adminUsername") || undefined,
  alertEmail: ctx("alertEmail") || undefined,
  matchSamples: Number(ctx("matchSamples") ?? 3),
});

Tags.of(stack).add("app", "talentmatch-ai");
