import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_integrations as integrations,
  aws_cloudfront as cloudfront,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cwActions,
  aws_cloudfront_origins as origins,
  aws_cognito as cognito,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_event_sources as events,
  aws_logs as logs,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  aws_secretsmanager as secretsmanager,
  aws_sns as sns,
  aws_sns_subscriptions as subscriptions,
  aws_sqs as sqs,
} from "aws-cdk-lib";
import type { Construct } from "constructs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BACKEND = join(ROOT, "backend");

export interface TalentMatchProps extends StackProps {
  novaFastModel: string;
  novaSmartModel: string;
  /** Resumes processed in parallel (worker Lambda concurrency). */
  workerConcurrency: number;
  /**
   * Optional ARN of an existing Secrets Manager secret holding a GitHub token (plain string).
   * Omit to analyze public GitHub profiles unauthenticated (60 requests/hour).
   */
  githubTokenSecretArn?: string;
  /**
   * Optional first user. Cognito emails them a temporary password (they must choose a new one at first sign-in).
   * Omit to create users yourself: see the `CreateUserCommand` stack output.
   */
  adminEmail?: string;
  adminUsername?: string;
  /** Where alarm notifications go. Defaults to adminEmail. The recipient must confirm the SNS subscription email. */
  alertEmail?: string;
  /** Matching Agent samples per resume (1 = cheapest, 3 = most consistent). */
  matchSamples: number;
}

/** Must match MAX_RECEIVES in backend/app/lambda_handlers.py */
const MAX_RECEIVES = 3;

export class TalentMatchStack extends Stack {
  constructor(scope: Construct, id: string, props: TalentMatchProps) {
    super(scope, id, props);

    // ------------------------------------------------------------------ sign-in (Cognito)

    // Invite-only: no self sign-up, so only users an admin creates can get in. Kept if the stack is deleted.
    const userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: `${id}-users`,
      selfSignUpEnabled: false,
      signInAliases: { username: true, email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: false, mutable: true } },
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
        tempPasswordValidity: Duration.days(7),
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.RETAIN,
      deletionProtection: true,
    });

    // Public browser client (no secret). The SPA signs in with username + password (USER_PASSWORD_AUTH).
    const userPoolClient = userPool.addClient("WebClient", {
      generateSecret: false,
      authFlows: { userPassword: true },
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });

    if (props.adminEmail) {
      new cognito.CfnUserPoolUser(this, "AdminUser", {
        userPoolId: userPool.userPoolId,
        username: props.adminUsername ?? "admin",
        desiredDeliveryMediums: ["EMAIL"],
        userAttributes: [
          { name: "email", value: props.adminEmail },
          { name: "email_verified", value: "true" },
        ],
      });
    }

    // ------------------------------------------------------------------ data

    // Saved job roles: business data, kept if the stack is deleted.
    const rolesTable = new dynamodb.TableV2(this, "RolesTable", {
      partitionKey: { name: "id", type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Screenings: META item + one item per candidate (the candidate library). Kept until deleted by a user.
    const screeningsTable = new dynamodb.TableV2(this, "ScreeningsTable", {
      partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "sk", type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: "ttl",
      // Candidate data: recoverable to any second in the last 35 days, and kept if the stack is deleted.
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Uploaded resumes / JDs and generated reports. Private; browsers use presigned URLs.
    const uploadsBucket = new s3.Bucket(this, "UploadsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: false,
      // Resumes are the customer's data: never auto-deleted with the stack.
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { id: "expire-reports", prefix: "reports/", expiration: Duration.days(7) },
        { id: "abort-mpu", abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
      // Presigned URLs are the access control; CORS only lets browsers make the PUT.
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET],
          allowedOrigins: ["*"],
          allowedHeaders: ["*"],
          exposedHeaders: ["ETag"],
          maxAge: 3600,
        },
      ],
    });

    // ------------------------------------------------------------------ queue

    const dlq = new sqs.Queue(this, "CandidateDlq", {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });
    const candidateQueue = new sqs.Queue(this, "CandidateQueue", {
      visibilityTimeout: Duration.minutes(15),
      retentionPeriod: Duration.days(1),
      enforceSSL: true,
      deadLetterQueue: { queue: dlq, maxReceiveCount: MAX_RECEIVES },
    });

    // ------------------------------------------------------------------ code

    // One bundle for both functions: app/ + pip deps, built in the Lambda Python image.
    // `-c prebuiltDeps=true` copies deps from backend/.lambda-deps (a previous bundle) instead of pip installing,
    // for deploying on a slow or offline connection. Only use it when requirements-lambda.txt hasn't changed.
    const prebuiltDeps = this.node.tryGetContext("prebuiltDeps") === "true";
    const install = prebuiltDeps
      ? "test -d .lambda-deps/boto3 && cp -r .lambda-deps/. /asset-output/ && "
      : "pip install --no-cache-dir -q -r requirements-lambda.txt -t /asset-output && ";
    const code = lambda.Code.fromAsset(BACKEND, {
      exclude: [".venv", ".venv/**", ".data", ".data/**", "tests", "tests/**", "**/__pycache__", ".env",
        ".pytest_cache", "*.md", "requirements-dev.txt", ...(prebuiltDeps ? [] : [".lambda-deps", ".lambda-deps/**"])],
      bundling: {
        image: lambda.Runtime.PYTHON_3_12.bundlingImage,
        command: [
          "bash", "-c",
          install +
          "cp -r app /asset-output/ && " +
          "find /asset-output -name '__pycache__' -type d -prune -exec rm -rf {} +",
        ],
      },
    });

    const env: Record<string, string> = {
      STORAGE: "aws",
      SCREENING_TTL_DAYS: "0", // candidate library keeps records until a user deletes them
      ROLES_TABLE: rolesTable.tableName,
      SCREENINGS_TABLE: screeningsTable.tableName,
      UPLOADS_BUCKET: uploadsBucket.bucketName,
      CANDIDATE_QUEUE_URL: candidateQueue.queueUrl,
      NOVA_FAST_MODEL: props.novaFastModel,
      NOVA_SMART_MODEL: props.novaSmartModel,
      GITHUB_ENABLED: "true",
      LOG_LEVEL: "INFO",
      // Matching Agent judgements per resume; the median verdict per requirement is used (accuracy vs. cost)
      MATCH_SAMPLES: String(props.matchSamples),
    };
    if (props.githubTokenSecretArn) env.GITHUB_TOKEN_SECRET_ARN = props.githubTokenSecretArn;

    const fnDefaults = {
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.X86_64,
      code,
      memorySize: 1024,
      tracing: lambda.Tracing.ACTIVE,
    } satisfies Partial<lambda.FunctionProps>;

    const workerFn = new lambda.Function(this, "WorkerFunction", {
      ...fnDefaults,
      description: "TalentMatch worker: JD fan-out, per-resume Resume/Matching/Report agents, optional GitHub analysis",
      handler: "app.lambda_handlers.worker_handler",
      timeout: Duration.minutes(5),
      environment: env,
      logGroup: new logs.LogGroup(this, "WorkerLogs", {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    const apiFn = new lambda.Function(this, "ApiFunction", {
      ...fnDefaults,
      description: "TalentMatch HTTP API (FastAPI via Mangum)",
      handler: "app.lambda_handlers.api_handler",
      timeout: Duration.seconds(29),
      environment: {
        ...env,
        WORKER_FUNCTION: workerFn.functionName,
        // Turns on token verification for every /api route (see backend/app/auth.py)
        COGNITO_USER_POOL_ID: userPool.userPoolId,
        COGNITO_CLIENT_ID: userPoolClient.userPoolClientId,
      },
      logGroup: new logs.LogGroup(this, "ApiLogs", {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    // Async "start" invocations: retry twice (enqueue is idempotent downstream).
    workerFn.configureAsyncInvoke({ retryAttempts: 2, maxEventAge: Duration.hours(1) });
    workerFn.addEventSource(
      new events.SqsEventSource(candidateQueue, {
        batchSize: 1,
        maxConcurrency: Math.max(2, props.workerConcurrency),
        reportBatchItemFailures: true,
      }),
    );

    // ------------------------------------------------------------------ permissions

    for (const fn of [apiFn, workerFn]) {
      rolesTable.grantReadWriteData(fn);
      screeningsTable.grantReadWriteData(fn);
      uploadsBucket.grantReadWrite(fn);
    }
    candidateQueue.grantSendMessages(workerFn);
    workerFn.grantInvoke(apiFn); // also used for on-demand GitHub re-analysis
    if (props.githubTokenSecretArn) {
      // Only the worker calls GitHub. GitHub reports reuse the uploads bucket (github-reports/) and screenings table (GH# items).
      secretsmanager.Secret.fromSecretCompleteArn(this, "GithubTokenSecret", props.githubTokenSecretArn).grantRead(workerFn);
    }

    // Bedrock: the inference profiles we use + the underlying Nova foundation models in any
    // region the (geo/global) profile may route to.
    const models = [...new Set([props.novaFastModel, props.novaSmartModel])];
    const bedrock = new iam.PolicyStatement({
      actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      resources: models.flatMap((m) => {
        const base = m.replace(/^(global|us|eu|apac|jp|au|ca)\./, "");
        return [
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${m}`,
          `arn:aws:bedrock:*::foundation-model/${base}`,
          `arn:aws:bedrock:::foundation-model/${base}`,
        ];
      }),
    });
    apiFn.addToRolePolicy(bedrock); // role create/update runs the JD Agent; interviewer briefings run the Briefing Agent
    workerFn.addToRolePolicy(bedrock);

    // ------------------------------------------------------------------ API

    const httpApi = new apigw.HttpApi(this, "HttpApi", {
      description: "TalentMatch API",
      defaultIntegration: new integrations.HttpLambdaIntegration("ApiIntegration", apiFn),
    });
    const stage = httpApi.defaultStage!.node.defaultChild as apigw.CfnStage;
    stage.defaultRouteSettings = { throttlingRateLimit: 50, throttlingBurstLimit: 100 };

    // Edge access log (one JSON line per request, including requests rejected before they reach Lambda).
    const accessLogs = new logs.LogGroup(this, "ApiAccessLogs", {
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    stage.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({
        requestId: "$context.requestId", ip: "$context.identity.sourceIp", method: "$context.httpMethod",
        route: "$context.routeKey", status: "$context.status", latencyMs: "$context.responseLatency",
        integrationError: "$context.integrationErrorMessage", error: "$context.error.message",
        userAgent: "$context.identity.userAgent",
      }),
    };

    // ------------------------------------------------------------------ observability

    // Metrics the app publishes itself (CloudWatch Embedded Metric Format, see backend/app/observability.py).
    const app = (metricName: string, dims: Record<string, string> = {}, stat = "Sum", period = Duration.minutes(5)) =>
      new cloudwatch.Metric({ namespace: "TalentMatch", metricName, dimensionsMap: dims, statistic: stat, period });
    const AGENTS = ["jd", "resume", "matching", "report", "briefing"];

    const alertTopic = new sns.Topic(this, "AlertTopic", { displayName: "TalentMatch AI alerts", enforceSSL: true });
    const alertEmail = props.alertEmail ?? props.adminEmail;
    if (alertEmail) alertTopic.addSubscription(new subscriptions.EmailSubscription(alertEmail));
    const alarms: cloudwatch.IAlarm[] = [];
    const alarm = (id: string, description: string, metric: cloudwatch.IMetric, threshold: number,
                   opts: { periods?: number; op?: cloudwatch.ComparisonOperator } = {}) => {
      const a = new cloudwatch.Alarm(this, id, {
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods: opts.periods ?? 1,
        comparisonOperator: opts.op ?? cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(new cwActions.SnsAction(alertTopic));
      alarms.push(a);
      return a;
    };

    alarm("DeadLetterAlarm", "Resumes failed all retries and landed in the dead-letter queue",
      dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(1) }), 1);
    alarm("QueueStuckAlarm", "Resumes have been waiting more than 15 minutes (workers not keeping up or failing)",
      candidateQueue.metricApproximateAgeOfOldestMessage({ period: Duration.minutes(5) }), 900);
    alarm("WorkerErrorsAlarm", "Worker Lambda is failing", workerFn.metricErrors({ period: Duration.minutes(5) }), 3);
    alarm("WorkerSlowAlarm", "Worker Lambda p95 duration is near its 5 minute timeout",
      workerFn.metricDuration({ period: Duration.minutes(5), statistic: "p95" }), 240_000);
    alarm("ApiErrorsAlarm", "API Lambda is failing", apiFn.metricErrors({ period: Duration.minutes(5) }), 3);
    alarm("Api5xxAlarm", "API is returning server errors", httpApi.metricServerError({ period: Duration.minutes(5) }), 5);
    // "AgentCalls" is published per Agent + Outcome; CloudWatch needs the exact dimension set, so sum the agents.
    alarm("AgentFailuresAlarm", "AI agent calls are failing after retries (model access, credentials or outages)",
      new cloudwatch.MathExpression({
        expression: "jd + resume + matching + report + briefing",
        period: Duration.minutes(15),
        usingMetrics: Object.fromEntries(AGENTS.map((a) =>
          [a, app("AgentCalls", { Agent: a, Outcome: "failed" }, "Sum", Duration.minutes(15))])),
      }), 5);
    alarm("BedrockThrottleAlarm", "Bedrock is throttling requests; consider lowering workerConcurrency or requesting a quota increase",
      app("Throttled", {}, "Sum", Duration.minutes(15)), 10);
    alarm("CandidateFailuresAlarm", "Many resumes are failing to process",
      app("CandidateOutcome", { Outcome: "error" }, "Sum", Duration.minutes(15)), 5);
    alarm("PromptInjectionAlarm", "A resume tried to give instructions to the AI (security signal)",
      app("QualityFlag", { Flag: "prompt_injection" }, "Sum", Duration.minutes(5)), 1);

    const widget = {
      graph: (title: string, left: cloudwatch.IMetric[], width = 8, extra: Partial<cloudwatch.GraphWidgetProps> = {}) =>
        new cloudwatch.GraphWidget({ title, left, width, height: 6, ...extra }),
    };
    const dashboard = new cloudwatch.Dashboard(this, "Dashboard", {
      dashboardName: `${id}-operations`,
      defaultInterval: Duration.hours(6),
    });
    dashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: "# TalentMatch AI: operations\nScreening throughput, AI agent health and quality, infrastructure. " +
          "Alarms notify the alert email. Logs: CloudWatch Logs Insights on the Worker/Api log groups; filter by `job_id`, `cand_id` or `request_id`.",
        width: 24, height: 2,
      }),
      new cloudwatch.AlarmStatusWidget({ title: "Alarms", alarms, width: 24, height: 3 }),
    );
    dashboard.addWidgets(
      widget.graph("Resumes processed", [
        app("CandidateOutcome", { Outcome: "done" }).with({ label: "Scored", color: "#2ca02c" }),
        app("CandidateOutcome", { Outcome: "error" }).with({ label: "Failed", color: "#d62728" }),
        app("CandidateOutcome", { Outcome: "retry" }).with({ label: "Retried (throttled)", color: "#ff7f0e" }),
      ], 8, { stacked: true }),
      widget.graph("Screenings started", [app("ScreeningStarted")], 4),
      widget.graph("Recommendations", ["Strong Shortlist", "Shortlist", "Maybe", "Reject"].map((v) =>
        app("Recommendation", { Value: v }).with({ label: v })), 6, { stacked: true }),
      widget.graph("Match score (average)", [app("MatchScore", {}, "Average")], 6),
    );
    dashboard.addWidgets(
      widget.graph("AI agent latency p95 (ms)", AGENTS.map((a) =>
        app("AgentLatencyMs", { Agent: a }, "p95").with({ label: a })), 8),
      widget.graph("AI agent calls by outcome", ["ok", "retry", "failed"].flatMap((o) =>
        AGENTS.map((a) => app("AgentCalls", { Agent: a, Outcome: o }).with({ label: `${a} ${o}` }))), 8),
      widget.graph("Tokens (input / output)", [
        ...AGENTS.map((a) => app("InputTokens", { Agent: a }).with({ label: `${a} in` })),
        ...AGENTS.map((a) => app("OutputTokens", { Agent: a }).with({ label: `${a} out` })),
      ], 8),
    );
    dashboard.addWidgets(
      widget.graph("Result quality flags", ["prompt_injection", "little_text", "skills_removed", "claims_unverified",
        "borderline", "score_capped", "contact_corrected", "years_adjusted"].map((f) =>
        app("QualityFlag", { Flag: f }).with({ label: f })), 12),
      widget.graph("Claims the AI made that the resume didn't support", [app("UnverifiedClaims"), app("MatchingIncomplete")], 6),
      widget.graph("Resume processing time (avg / p95 ms)", [
        app("CandidateDurationMs", {}, "Average").with({ label: "avg" }),
        app("CandidateDurationMs", {}, "p95").with({ label: "p95" }),
      ], 6),
    );
    dashboard.addWidgets(
      widget.graph("API requests by status", ["2xx", "4xx", "5xx"].map((s) =>
        app("ApiRequests", { StatusClass: s }).with({ label: s })), 8),
      widget.graph("API latency (ms)", [app("ApiLatencyMs", {}, "Average").with({ label: "avg" }),
        app("ApiLatencyMs", {}, "p95").with({ label: "p95" })], 8),
      widget.graph("Gateway 5xx / 4xx", [httpApi.metricServerError(), httpApi.metricClientError()], 8),
    );
    dashboard.addWidgets(
      widget.graph("Lambda errors", [workerFn.metricErrors().with({ label: "worker" }), apiFn.metricErrors().with({ label: "api" })], 8),
      widget.graph("Lambda duration p95 (ms)", [
        workerFn.metricDuration({ statistic: "p95" }).with({ label: "worker" }),
        apiFn.metricDuration({ statistic: "p95" }).with({ label: "api" })], 8),
      widget.graph("Lambda throttles / concurrency", [
        workerFn.metricThrottles().with({ label: "worker throttles" }),
        apiFn.metricThrottles().with({ label: "api throttles" }),
        workerFn.metric("ConcurrentExecutions", { statistic: "Maximum" }).with({ label: "worker concurrency" })], 8),
    );
    dashboard.addWidgets(
      widget.graph("Queue depth", [candidateQueue.metricApproximateNumberOfMessagesVisible().with({ label: "waiting" }),
        candidateQueue.metricApproximateNumberOfMessagesNotVisible().with({ label: "in flight" }),
        dlq.metricApproximateNumberOfMessagesVisible().with({ label: "dead-letter", color: "#d62728" })], 12),
      widget.graph("Oldest waiting resume (s)", [candidateQueue.metricApproximateAgeOfOldestMessage()], 12),
    );
    dashboard.addWidgets(
      new cloudwatch.LogQueryWidget({
        title: "Recent errors (worker + api)",
        logGroupNames: [workerFn.logGroup.logGroupName, apiFn.logGroup.logGroupName],
        queryString: "fields @timestamp, level, logger, msg, job_id, cand_id, request_id, error_type\n" +
          "| filter level in [\"ERROR\", \"WARNING\"]\n| sort @timestamp desc\n| limit 50",
        width: 24, height: 7,
      }),
    );

    // ------------------------------------------------------------------ web app (S3 + CloudFront)

    // The built React app (frontend/dist: run `npm run build` in frontend/ first; `npm run deploy` does it).
    // One HTTPS domain serves the UI and forwards /api/* to the HTTP API, so the browser makes same-origin calls.
    const webBucket = new s3.Bucket(this, "WebBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY, // static build output, rebuilt on every deploy
      autoDeleteObjects: true,
    });

    // Deep links like /?view=roles are handled by the SPA: rewrite extension-less paths to index.html.
    // (Done here, not with distribution-wide error pages, so API 403/404 responses stay intact.)
    const spaRewrite = new cloudfront.Function(this, "SpaRewrite", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event){var r=event.request;if(r.uri.indexOf('.')===-1){r.uri='/index.html';}return r;}",
      ),
    });

    // Strict browser security headers for the app. Only what the app needs is allowed: its own files, the Cognito
    // sign-in endpoint, and S3 (presigned uploads/downloads). `unsafe-inline` is for styles only (the animation library).
    const region = this.region;
    const webHeaders = new cloudfront.ResponseHeadersPolicy(this, "WebHeaders", {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self' data:",
            `connect-src 'self' https://cognito-idp.${region}.amazonaws.com https://*.s3.${region}.amazonaws.com`,
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
          ].join("; "),
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
      },
    });

    const distribution = new cloudfront.Distribution(this, "WebDistribution", {
      comment: "TalentMatch AI web app",
      defaultRootObject: "index.html",
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: webHeaders,
        compress: true,
        functionAssociations: [{ function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        "/api/*": {
          origin: new origins.HttpOrigin(Fn.select(2, Fn.split("/", httpApi.apiEndpoint)), {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          // Forwards the Authorization header (Cognito token) and query strings to the API.
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        },
      },
    });

    new s3deploy.BucketDeployment(this, "WebDeployment", {
      sources: [s3deploy.Source.asset(join(ROOT, "frontend", "dist"))],
      destinationBucket: webBucket,
      distribution,
      distributionPaths: ["/*"],
      prune: true,
    });

    // ------------------------------------------------------------------ outputs

    new CfnOutput(this, "DashboardUrl", {
      value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=${dashboard.dashboardName}`,
    });
    new CfnOutput(this, "AlertTopicArn", { value: alertTopic.topicArn, description: "Subscribe more people to this SNS topic" });
    new CfnOutput(this, "WebUrl", { value: `https://${distribution.distributionDomainName}`, description: "Open this in the browser" });
    new CfnOutput(this, "ApiEndpoint", { value: httpApi.apiEndpoint });
    new CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new CfnOutput(this, "UserPoolClientId", { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, "CreateUserCommand", {
      description: "Run to add a user; they choose their own password at first sign-in",
      value:
        `aws cognito-idp admin-create-user --region ${this.region} --user-pool-id ${userPool.userPoolId} ` +
        `--username <username> --temporary-password '<Temp#Pass12345>'`,
    });
    new CfnOutput(this, "RolesTableName", { value: rolesTable.tableName });
    new CfnOutput(this, "ScreeningsTableName", { value: screeningsTable.tableName });
    new CfnOutput(this, "UploadsBucketName", { value: uploadsBucket.bucketName });
    new CfnOutput(this, "CandidateQueueUrl", { value: candidateQueue.queueUrl });
    new CfnOutput(this, "WorkerFunctionName", { value: workerFn.functionName });
    new CfnOutput(this, "DeadLetterQueueUrl", { value: dlq.queueUrl });
  }
}
