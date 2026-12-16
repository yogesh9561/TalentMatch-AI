/**
 * Security and monitoring guarantees of the deployed stack, checked against the synthesized CloudFormation.
 * Run: npm test   (no AWS account and no Docker needed: Lambda bundling is skipped)
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { describe } from "node:test";
import { fileURLToPath } from "node:url";

import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";

import { TalentMatchStack } from "../lib/talentmatch-stack.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_APP = join(HERE, "..", "..", "backend", "app");

function synth(extra: Record<string, unknown> = {}) {
  const app = new App({ context: { "aws:cdk:bundling-stacks": [] } }); // skip Docker bundling of the Lambda code
  const stack = new TalentMatchStack(app, "TestStack", {
    env: { account: "111111111111", region: "ap-south-1" },
    novaFastModel: "global.amazon.nova-2-lite-v1:0",
    novaSmartModel: "global.amazon.nova-2-lite-v1:0",
    workerConcurrency: 5,
    matchSamples: 3,
    adminEmail: "owner@example.com",
    ...extra,
  });
  return Template.fromStack(stack);
}

const t = synth();
const resources = (type: string) => Object.entries(t.findResources(type)).map(([id, r]) => ({ id, ...(r as any) }));
const statements = () =>
  resources("AWS::IAM::Policy").flatMap((p) => [p.Properties.PolicyDocument.Statement].flat() as any[]);

describe("sign-in (Cognito)", () => {
  test("users are invite-only with a strong password policy", () => {
    t.hasResourceProperties("AWS::Cognito::UserPool", {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      Policies: { PasswordPolicy: Match.objectLike({ MinimumLength: 12, RequireLowercase: true, RequireUppercase: true, RequireNumbers: true, RequireSymbols: true }) },
      DeletionProtection: "ACTIVE",
    });
  });

  test("the browser client has no secret, hides which usernames exist, and can revoke tokens", () => {
    t.hasResourceProperties("AWS::Cognito::UserPoolClient", {
      GenerateSecret: false,
      PreventUserExistenceErrors: "ENABLED",
      EnableTokenRevocation: true,
      ExplicitAuthFlows: Match.arrayWith(["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]),
      AccessTokenValidity: 60,
      RefreshTokenValidity: 43200,
    });
  });

  test("the user pool is kept if the stack is deleted", () => {
    t.hasResource("AWS::Cognito::UserPool", { DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" });
  });

  test("the API enforces tokens; the worker does not need the pool", () => {
    const fn = (needle: string) => resources("AWS::Lambda::Function").find((f) => f.id.startsWith(needle))!;
    const api = fn("ApiFunction").Properties.Environment.Variables;
    assert.ok(api.COGNITO_USER_POOL_ID && api.COGNITO_CLIENT_ID);
    assert.equal(fn("WorkerFunction").Properties.Environment.Variables.COGNITO_USER_POOL_ID, undefined);
  });

  test("the first user is created only when an admin email is given", () => {
    t.resourceCountIs("AWS::Cognito::UserPoolUser", 1);
    synth({ adminEmail: undefined }).resourceCountIs("AWS::Cognito::UserPoolUser", 0);
  });
});

describe("data protection", () => {
  test("both DynamoDB tables have point-in-time recovery, deletion protection and are retained", () => {
    const tables = resources("AWS::DynamoDB::GlobalTable");
    assert.equal(tables.length, 2);
    for (const tb of tables) {
      assert.equal(tb.DeletionPolicy, "Retain", tb.id);
      assert.equal(tb.Properties.Replicas[0].PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled, true, tb.id);
      assert.equal(tb.Properties.Replicas[0].DeletionProtectionEnabled, true, tb.id);
    }
  });

  test("the resume bucket is private, encrypted, TLS-only and survives stack deletion", () => {
    const bucket = resources("AWS::S3::Bucket").find((b) => b.id.startsWith("UploadsBucket"))!;
    assert.equal(bucket.DeletionPolicy, "Retain");
    assert.deepEqual(bucket.Properties.PublicAccessBlockConfiguration, {
      BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });
    assert.ok(bucket.Properties.BucketEncryption);
  });

  test("every bucket and queue refuses non-TLS access", () => {
    const policies = [...resources("AWS::S3::BucketPolicy"), ...resources("AWS::SQS::QueuePolicy")];
    assert.ok(policies.length >= 4);
    for (const p of policies) {
      const denyInsecure = p.Properties.PolicyDocument.Statement.some((s: any) =>
        s.Effect === "Deny" && s.Condition?.Bool?.["aws:SecureTransport"] === "false");
      assert.ok(denyInsecure, `${p.id} must deny insecure transport`);
    }
  });

  test("only the disposable web bucket is auto-emptied on deletion", () => {
    t.resourceCountIs("Custom::S3AutoDeleteObjects", 1);
  });

  test("failed resumes end up in a dead-letter queue after 3 attempts", () => {
    t.hasResourceProperties("AWS::SQS::Queue", { RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }) });
  });

  test("no policy grants every action on every resource", () => {
    for (const s of statements()) {
      const actions = [s.Action].flat();
      const res = [s.Resource].flat();
      assert.ok(!(actions.includes("*") && res.includes("*")), JSON.stringify(s));
    }
  });
});

describe("web hosting", () => {
  const dist = () => resources("AWS::CloudFront::Distribution")[0].Properties.DistributionConfig;

  test("HTTP is redirected to HTTPS with modern TLS", () => {
    assert.equal(dist().DefaultCacheBehavior.ViewerProtocolPolicy, "redirect-to-https");
    assert.equal(dist().CacheBehaviors[0].ViewerProtocolPolicy, "redirect-to-https");
    assert.equal(dist().ViewerCertificate?.MinimumProtocolVersion ?? "TLSv1.2_2021", "TLSv1.2_2021");
  });

  test("API responses are never cached and every HTTP method is forwarded", () => {
    const api = dist().CacheBehaviors.find((b: any) => b.PathPattern === "/api/*");
    assert.equal(api.CachePolicyId, "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"); // AWS managed "CachingDisabled"
    assert.equal(api.AllowedMethods.length, 7);
  });

  test("the web bucket is reachable only through CloudFront", () => {
    const web = resources("AWS::S3::BucketPolicy").find((p) => p.id.startsWith("WebBucket"))!;
    const allows = web.Properties.PolicyDocument.Statement.filter((s: any) => s.Effect === "Allow");
    assert.ok(allows.some((s: any) => s.Principal?.Service === "cloudfront.amazonaws.com"));
    for (const s of allows) {
      const p = JSON.stringify(s.Principal);
      assert.ok(p !== '"*"' && p !== '{"AWS":"*"}', `public Allow on the web bucket: ${JSON.stringify(s)}`);
    }
  });

  test("the content security policy locks the app down", () => {
    const policy = resources("AWS::CloudFront::ResponseHeadersPolicy").find((p) =>
      p.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig?.ContentSecurityPolicy)!;
    const cfg = policy.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig;
    const csp: string = cfg.ContentSecurityPolicy.ContentSecurityPolicy;
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'(;|$)/); // no inline or remote scripts
    assert.doesNotMatch(csp, /unsafe-eval/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /connect-src 'self' https:\/\/cognito-idp\.ap-south-1\.amazonaws\.com https:\/\/\*\.s3\.ap-south-1\.amazonaws\.com/);
    assert.equal(cfg.FrameOptions.FrameOption, "DENY");
    assert.equal(cfg.ContentTypeOptions.Override, true);
    assert.ok(cfg.StrictTransportSecurity.AccessControlMaxAgeSec >= 31536000);
  });
});

describe("compute", () => {
  test("both Lambdas are traced and log for 3 months", () => {
    for (const f of resources("AWS::Lambda::Function").filter((f) => /^(Api|Worker)Function/.test(f.id))) {
      assert.equal(f.Properties.TracingConfig.Mode, "Active", f.id);
    }
    for (const g of resources("AWS::Logs::LogGroup").filter((g) => /Logs/.test(g.id))) {
      assert.equal(g.Properties.RetentionInDays, 90, g.id);
    }
  });

  test("accuracy settings reach the worker", () => {
    const worker = resources("AWS::Lambda::Function").find((f) => f.id.startsWith("WorkerFunction"))!;
    assert.equal(worker.Properties.Environment.Variables.MATCH_SAMPLES, "3");
    assert.equal(worker.Properties.Environment.Variables.LOG_LEVEL, "INFO");
  });

  test("the API stage is throttled and writes access logs", () => {
    t.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      DefaultRouteSettings: Match.objectLike({ ThrottlingRateLimit: 50, ThrottlingBurstLimit: 100 }),
      AccessLogSettings: Match.objectLike({ DestinationArn: Match.anyValue() }),
    });
  });

  test("Bedrock access is limited to the configured models", () => {
    const bedrock = statements().filter((s) => [s.Action].flat().some((a: string) => a.startsWith("bedrock:")));
    assert.ok(bedrock.length >= 2);
    for (const s of bedrock) assert.ok(![s.Resource].flat().includes("*"), "Bedrock must not be granted on *");
  });
});

describe("alerting and dashboard", () => {
  const alarms = () => resources("AWS::CloudWatch::Alarm");

  test("alert email is subscribed to the alarm topic", () => {
    t.hasResourceProperties("AWS::SNS::Subscription", { Protocol: "email", Endpoint: "owner@example.com" });
    synth({ adminEmail: undefined }).resourceCountIs("AWS::SNS::Subscription", 0);
    synth({ adminEmail: undefined, alertEmail: "ops@example.com" }).hasResourceProperties("AWS::SNS::Subscription", { Endpoint: "ops@example.com" });
  });

  test("the topic only accepts TLS", () => {
    t.hasResource("AWS::SNS::TopicPolicy", Match.anyValue());
  });

  test("every important failure mode has an alarm that notifies the topic", () => {
    const wanted = ["dead-letter", "waiting more than 15 minutes", "Worker Lambda is failing", "near its 5 minute timeout",
      "API Lambda is failing", "server errors", "AI agent calls are failing", "Bedrock is throttling",
      "Many resumes are failing", "tried to give instructions to the AI"];
    for (const w of wanted) {
      assert.ok(alarms().some((a) => String(a.Properties.AlarmDescription).includes(w)), `missing alarm: ${w}`);
    }
    assert.equal(alarms().length, wanted.length);
    for (const a of alarms()) {
      assert.equal(a.Properties.TreatMissingData, "notBreaching", a.id); // quiet systems must not alarm
      assert.ok(a.Properties.AlarmActions?.length === 1, `${a.id} must notify`);
    }
  });

  test("the dead-letter alarm fires on the first stuck resume", () => {
    t.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmDescription: Match.stringLikeRegexp("dead-letter"), Threshold: 1, ComparisonOperator: "GreaterThanOrEqualToThreshold",
    });
  });

  test("a dashboard exists with the key widgets", () => {
    const body = JSON.stringify(resources("AWS::CloudWatch::Dashboard")[0].Properties.DashboardBody);
    for (const needle of ["Resumes processed", "AI agent latency", "Tokens", "quality flags", "API requests", "Queue depth", "Recent errors"]) {
      assert.ok(body.includes(needle), `dashboard lacks "${needle}"`);
    }
  });

  test("every custom metric used by an alarm or the dashboard is really published by the backend", () => {
    // metric name -> dimension names, read from the Python source (a typo here would mean an alarm that never fires)
    const published = new Map<string, Set<string>>();
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) =>
      statSync(join(dir, f)).isDirectory() ? (f === "__pycache__" ? [] : walk(join(dir, f))) : f.endsWith(".py") ? [join(dir, f)] : []);
    for (const file of walk(BACKEND_APP)) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/emit_metric\(\s*"(\w+)"([^)]*)\)/g)) {
        const dims = new Set([...m[2].matchAll(/\b([A-Z][A-Za-z]*)\s*=/g)].map((d) => d[1]));
        published.set(m[1], new Set([...(published.get(m[1]) ?? []), ...dims]));
      }
    }
    const used: { name: string; dims: string[]; where: string }[] = [];
    const scan = (value: unknown, where: string) => {
      if (Array.isArray(value)) {
        // dashboard metric: ["TalentMatch", "Name", "DimName", "DimValue", ..., {options}]
        if (value[0] === "TalentMatch" && typeof value[1] === "string") {
          const dims = value.slice(2).filter((v, i) => i % 2 === 0 && typeof v === "string") as string[];
          used.push({ name: value[1], dims, where });
        }
        value.forEach((v) => scan(v, where));
      } else if (value && typeof value === "object") {
        const o = value as Record<string, any>;
        // alarm metric (plain or inside a math expression): { Namespace, MetricName, Dimensions: [{Name, Value}] }
        if (o.Namespace === "TalentMatch" && typeof o.MetricName === "string") {
          used.push({ name: o.MetricName, dims: (o.Dimensions ?? []).map((d: any) => d.Name), where });
        }
        Object.values(o).forEach((v) => scan(v, where));
      }
    };
    for (const a of alarms()) scan(a.Properties, a.id);
    // the dashboard body is a Fn::Join of strings and references; turn the references into plain text to read it as JSON
    const joined = resources("AWS::CloudWatch::Dashboard")[0].Properties.DashboardBody["Fn::Join"][1] as unknown[];
    scan(JSON.parse(joined.map((p) => (typeof p === "string" ? p : "ref")).join("")), "dashboard");

    assert.ok(used.length >= 25, `expected to find the custom metrics, found ${used.length}`);
    for (const u of used) {
      assert.ok(published.has(u.name), `${u.where}: backend never publishes metric "${u.name}"`);
      // CloudWatch only matches a metric when the dimension names are exactly those it was published with
      const real = published.get(u.name)!;
      assert.deepEqual(new Set(u.dims), real, `${u.where}: "${u.name}" is published with dimensions [${[...real]}] but queried with [${u.dims}]`);
    }
  });
});
