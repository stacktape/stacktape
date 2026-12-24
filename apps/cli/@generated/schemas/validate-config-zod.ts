// @ts-nocheck
import { z } from "zod"

// Expressions used more than once are defined once, before their first use.
const __stacktapeSharedZod0 = z.string()
const __stacktapeSharedZod1 = __stacktapeSharedZod0.optional()
const __stacktapeSharedZod2 = z.enum(["af-south-1","ap-east-1","ap-northeast-1","ap-northeast-2","ap-northeast-3","ap-south-1","ap-southeast-1","ap-southeast-2","ca-central-1","eu-central-1","eu-north-1","eu-south-1","eu-west-1","eu-west-2","eu-west-3","me-south-1","sa-east-1","us-east-1","us-east-2","us-west-1","us-west-2"])
const __stacktapeSharedZod3 = z.enum(["internet","scoping-workloads-in-vpc","vpc","whitelisted-ips-only"]).default("internet")
const __stacktapeSharedZod4 = z.array(__stacktapeSharedZod0)
const __stacktapeSharedZod5 = __stacktapeSharedZod4.optional()
const __stacktapeSharedZod6 = z.any()
const __stacktapeSharedZod7 = z.record(__stacktapeSharedZod0, __stacktapeSharedZod6)
const __stacktapeSharedZod8 = __stacktapeSharedZod7.optional()
const __stacktapeSharedZod9 = z.preprocess((val) => typeof val === "boolean" ? val : val === "true" ? true : val === "false" ? false : val, z.boolean())
const __stacktapeSharedZod10 = __stacktapeSharedZod9.optional()
const __stacktapeSharedZod11 = __stacktapeSharedZod10.default(false)
const __stacktapeSharedZod12 = z.enum(["continue","fail"]).optional()
const __stacktapeSharedZod13 = z.array(z.strictObject({
  "scriptName": __stacktapeSharedZod0,
  "skipOnCI": __stacktapeSharedZod11,
  "skipOnLocal": __stacktapeSharedZod11,
  "onFailure": __stacktapeSharedZod12.default("fail") })).optional()
const __stacktapeSharedZod14 = z.enum(["capture","ignore","inherit"]).optional().default("capture")
const __stacktapeSharedZod15 = z.preprocess((val) => typeof val === "number" ? val : typeof val === "string" ? Number(val) : val, z.number())
const __stacktapeSharedZod16 = z.array(z.strictObject({
  "name": __stacktapeSharedZod0,
  "value": z.union([__stacktapeSharedZod0, __stacktapeSharedZod15, __stacktapeSharedZod9]) })).optional()
const __stacktapeSharedZod17 = __stacktapeSharedZod10.default(true)
const __stacktapeSharedZod18 = z.strictObject({
  "enabled": __stacktapeSharedZod17,
  "stages": __stacktapeSharedZod5 }).optional()
const __stacktapeSharedZod19 = __stacktapeSharedZod15.optional()
const __stacktapeSharedZod20 = __stacktapeSharedZod19.default(0)
const __stacktapeSharedZod21 = __stacktapeSharedZod19.default(10)
const __stacktapeSharedZod22 = z.array(z.strictObject({
  "name": __stacktapeSharedZod0,
  "value": __stacktapeSharedZod0 })).optional()
const __stacktapeSharedZod23 = z.enum(["ec2","gateway","ha-ec2"])
const __stacktapeSharedZod24 = z.literal(2)
const __stacktapeSharedZod25 = z.literal(3)
const __stacktapeSharedZod26 = __stacktapeSharedZod19.default(1)
const __stacktapeSharedZod27 = z.strictObject({
  "enabled": __stacktapeSharedZod10,
  "samplingRate": __stacktapeSharedZod26 })
const __stacktapeSharedZod28 = __stacktapeSharedZod19.default(30)
const __stacktapeSharedZod29 = z.literal(false)
const __stacktapeSharedZod30 = __stacktapeSharedZod19.default(5)
const __stacktapeSharedZod31 = z.literal("application-load-balancer")
const __stacktapeSharedZod32 = z.enum(["internal","internet"]).optional()
const __stacktapeSharedZod33 = z.strictObject({
  "domainName": __stacktapeSharedZod0,
  "customCertificateArn": __stacktapeSharedZod1,
  "disableDnsRecordCreation": __stacktapeSharedZod11 })
const __stacktapeSharedZod34 = z.array(__stacktapeSharedZod33)
const __stacktapeSharedZod35 = z.union([__stacktapeSharedZod4, __stacktapeSharedZod34]).optional()
const __stacktapeSharedZod36 = z.enum(["HTTP","HTTPS"])
const __stacktapeSharedZod37 = __stacktapeSharedZod36.optional()
const __stacktapeSharedZod38 = __stacktapeSharedZod9.default(false)
const __stacktapeSharedZod39 = z.literal(true)
const __stacktapeSharedZod40 = z.strictObject({
  "none": __stacktapeSharedZod39 })
const __stacktapeSharedZod41 = z.strictObject({
  "whitelist": __stacktapeSharedZod4 })
const __stacktapeSharedZod42 = z.strictObject({
  "allExcept": __stacktapeSharedZod4 })
const __stacktapeSharedZod43 = z.strictObject({
  "all": __stacktapeSharedZod39 })
const __stacktapeSharedZod44 = z.union([__stacktapeSharedZod43, __stacktapeSharedZod40, __stacktapeSharedZod41]).optional()
const __stacktapeSharedZod45 = z.strictObject({
  "cacheMethods": z.array(z.enum(["GET","HEAD","OPTIONS"])).optional(),
  "minTTL": __stacktapeSharedZod19,
  "maxTTL": __stacktapeSharedZod19,
  "defaultTTL": __stacktapeSharedZod19,
  "disableCompression": __stacktapeSharedZod11,
  "cacheKeyParameters": z.strictObject({
    "cookies": z.union([__stacktapeSharedZod40, __stacktapeSharedZod41, __stacktapeSharedZod42, __stacktapeSharedZod43]).optional(),
    "headers": z.union([__stacktapeSharedZod40, __stacktapeSharedZod41]).optional(),
    "queryString": __stacktapeSharedZod44 }).optional(),
  "cachePolicyId": __stacktapeSharedZod1 })
const __stacktapeSharedZod46 = __stacktapeSharedZod45.optional()
const __stacktapeSharedZod47 = z.strictObject({
  "customRequestHeaders": z.array(z.strictObject({
    "headerName": __stacktapeSharedZod0,
    "value": __stacktapeSharedZod0 })).optional(),
  "allowedMethods": z.array(z.enum(["DELETE","GET","HEAD","OPTIONS","PATCH","POST","PUT"])).optional(),
  "cookies": z.union([__stacktapeSharedZod40, __stacktapeSharedZod41, __stacktapeSharedZod43]).optional(),
  "headers": z.union([__stacktapeSharedZod40, __stacktapeSharedZod41, z.strictObject({
      "allViewer": __stacktapeSharedZod39 }), z.strictObject({
      "allViewerAndWhitelistCloudFront": __stacktapeSharedZod4 }), __stacktapeSharedZod42]).optional(),
  "queryString": __stacktapeSharedZod44,
  "originRequestPolicyId": __stacktapeSharedZod1 }).optional()
const __stacktapeSharedZod48 = z.strictObject({
  "type": __stacktapeSharedZod31,
  "properties": z.strictObject({
    "loadBalancerName": __stacktapeSharedZod0,
    "listenerPort": __stacktapeSharedZod19,
    "originDomainName": __stacktapeSharedZod1 }) })
const __stacktapeSharedZod49 = z.literal("http-api-gateway")
const __stacktapeSharedZod50 = z.strictObject({
  "type": __stacktapeSharedZod49,
  "properties": z.strictObject({
    "httpApiGatewayName": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod51 = z.literal("function")
const __stacktapeSharedZod52 = z.strictObject({
  "type": __stacktapeSharedZod51,
  "properties": z.strictObject({
    "functionName": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod53 = z.literal("custom-origin")
const __stacktapeSharedZod54 = z.literal("bucket")
const __stacktapeSharedZod55 = z.strictObject({
  "type": __stacktapeSharedZod54,
  "properties": z.strictObject({
    "bucketName": __stacktapeSharedZod0,
    "disableUrlNormalization": __stacktapeSharedZod11 }) })
const __stacktapeSharedZod56 = z.strictObject({
  "onRequest": __stacktapeSharedZod1,
  "onResponse": __stacktapeSharedZod1,
  "onOriginRequest": __stacktapeSharedZod1,
  "onOriginResponse": __stacktapeSharedZod1 }).optional()
const __stacktapeSharedZod57 = z.array(z.strictObject({
  "path": __stacktapeSharedZod0,
  "routePrefix": __stacktapeSharedZod1,
  "routeTo": z.union([__stacktapeSharedZod48, __stacktapeSharedZod50, __stacktapeSharedZod52, z.strictObject({
      "type": __stacktapeSharedZod53,
      "properties": z.strictObject({
        "domainName": __stacktapeSharedZod0,
        "protocol": __stacktapeSharedZod37,
        "port": __stacktapeSharedZod19 }) }), __stacktapeSharedZod55]).optional(),
  "cachingOptions": __stacktapeSharedZod46,
  "forwardingOptions": __stacktapeSharedZod47,
  "edgeFunctions": __stacktapeSharedZod56 })).optional()
const __stacktapeSharedZod58 = __stacktapeSharedZod34.optional()
const __stacktapeSharedZod59 = z.enum(["PriceClass_100","PriceClass_200","PriceClass_All"]).optional()
const __stacktapeSharedZod60 = __stacktapeSharedZod1.default("/404.html")
const __stacktapeSharedZod61 = __stacktapeSharedZod1.default("/index.html")
const __stacktapeSharedZod62 = z.enum(["avg","max","min","p90","p95","p99","sum"]).optional().default("avg")
const __stacktapeSharedZod63 = z.enum(["GreaterThanOrEqualToThreshold","GreaterThanThreshold","LessThanOrEqualToThreshold","LessThanThreshold"]).optional()
const __stacktapeSharedZod64 = __stacktapeSharedZod63.default("GreaterThanThreshold")
const __stacktapeSharedZod65 = z.strictObject({
  "thresholdPercent": __stacktapeSharedZod15,
  "comparisonOperator": __stacktapeSharedZod64 })
const __stacktapeSharedZod66 = __stacktapeSharedZod19.default(60)
const __stacktapeSharedZod67 = z.strictObject({
  "period": __stacktapeSharedZod66,
  "evaluationPeriods": __stacktapeSharedZod26,
  "breachedPeriods": __stacktapeSharedZod26 }).optional()
const __stacktapeSharedZod68 = z.strictObject({
  "type": z.literal("slack-app"),
  "properties": z.strictObject({
    "channel": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod69 = z.strictObject({
  "webhookUrl": __stacktapeSharedZod0 })
const __stacktapeSharedZod70 = z.strictObject({
  "type": z.literal("email"),
  "properties": z.strictObject({
    "sender": __stacktapeSharedZod0,
    "recipient": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod71 = z.record(__stacktapeSharedZod0, __stacktapeSharedZod0).optional()
const __stacktapeSharedZod72 = z.strictObject({
  "type": z.literal("console-channel"),
  "properties": z.strictObject({
    "channelName": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod73 = z.array(z.union([z.strictObject({
    "type": z.literal("slack"),
    "properties": z.strictObject({
      "conversationId": __stacktapeSharedZod0,
      "accessToken": __stacktapeSharedZod0 }) }), __stacktapeSharedZod68, z.strictObject({
    "type": z.literal("ms-teams"),
    "properties": __stacktapeSharedZod69 }), __stacktapeSharedZod70, z.strictObject({
    "type": z.literal("discord"),
    "properties": __stacktapeSharedZod69 }), z.strictObject({
    "type": z.literal("webhook"),
    "properties": z.strictObject({
      "url": __stacktapeSharedZod0,
      "secret": __stacktapeSharedZod1,
      "headers": __stacktapeSharedZod71 }) }), __stacktapeSharedZod72])).optional()
const __stacktapeSharedZod74 = z.strictObject({
  "trigger": z.union([z.strictObject({
      "type": z.literal("application-load-balancer-custom"),
      "properties": z.strictObject({
        "metric": z.enum(["ActiveConnectionCount","AnomalousHostCount","ClientTLSNegotiationErrorCount","ConsumedLCUs","DesyncMitigationMode_NonCompliant_Request_Count","DroppedInvalidHeaderRequestCount","ELBAuthError","ELBAuthFailure","ELBAuthLatency","ELBAuthRefreshTokenSuccess","ELBAuthSuccess","ELBAuthUserClaimsSizeExceeded","ForwardedInvalidHeaderRequestCount","GrpcRequestCount","HTTPCode_ELB_3XX_Count","HTTPCode_ELB_4XX_Count","HTTPCode_ELB_500_Count","HTTPCode_ELB_502_Count","HTTPCode_ELB_503_Count","HTTPCode_ELB_504_Count","HTTPCode_ELB_5XX_Count","HTTPCode_Target_2XX_Count","HTTPCode_Target_3XX_Count","HTTPCode_Target_4XX_Count","HTTPCode_Target_5XX_Count","HTTP_Fixed_Response_Count","HTTP_Redirect_Count","HTTP_Redirect_Url_Limit_Exceeded_Count","HealthyHostCount","HealthyStateDNS","HealthyStateRouting","IPv6ProcessedBytes","IPv6RequestCount","LambdaInternalError","LambdaTargetProcessedBytes","LambdaUserError","MitigatedHostCount","NewConnectionCount","NonStickyRequestCount","ProcessedBytes","RejectedConnectionCount","RequestCount","RequestCountPerTarget","RuleEvaluations","TargetConnectionErrorCount","TargetResponseTime","TargetTLSNegotiationErrorCount","UnHealthyHostCount","UnhealthyRoutingRequestCount","UnhealthyStateDNS","UnhealthyStateRouting"]),
        "threshold": __stacktapeSharedZod15,
        "statistic": __stacktapeSharedZod62,
        "comparisonOperator": __stacktapeSharedZod64 }) }), z.strictObject({
      "type": z.literal("application-load-balancer-error-rate"),
      "properties": __stacktapeSharedZod65 }), z.strictObject({
      "type": z.literal("application-load-balancer-unhealthy-targets"),
      "properties": z.strictObject({
        "thresholdPercent": __stacktapeSharedZod15,
        "onlyIncludeTargets": __stacktapeSharedZod5,
        "comparisonOperator": __stacktapeSharedZod63 }) })]),
  "evaluation": __stacktapeSharedZod67,
  "notificationChannels": __stacktapeSharedZod73,
  "includeInHistory": __stacktapeSharedZod17,
  "description": __stacktapeSharedZod1 })
const __stacktapeSharedZod75 = z.record(__stacktapeSharedZod0, __stacktapeSharedZod7).optional()
const __stacktapeSharedZod76 = z.literal("appsync-api")
const __stacktapeSharedZod77 = z.strictObject({
  "type": z.literal("aws-iam") })
const __stacktapeSharedZod78 = z.literal("user-auth-pool")
const __stacktapeSharedZod79 = z.literal(1)
const __stacktapeSharedZod80 = z.literal(30)
const __stacktapeSharedZod81 = z.literal(5)
const __stacktapeSharedZod82 = z.literal(60)
const __stacktapeSharedZod83 = z.literal(7)
const __stacktapeSharedZod84 = z.union([__stacktapeSharedZod79, z.literal(120), z.literal(14), z.literal(150), z.literal(180), z.literal(1827), __stacktapeSharedZod25, __stacktapeSharedZod80, z.literal(365), z.literal(3653), z.literal(400), __stacktapeSharedZod81, z.literal(545), __stacktapeSharedZod82, __stacktapeSharedZod83, z.literal(731), z.literal(90)]).optional()
const __stacktapeSharedZod85 = __stacktapeSharedZod84.default(30)
const __stacktapeSharedZod86 = __stacktapeSharedZod19.default(300)
const __stacktapeSharedZod87 = z.strictObject({
  "type": z.literal("http-endpoint"),
  "properties": z.strictObject({
    "endpointUrl": __stacktapeSharedZod0,
    "gzipEncodingEnabled": __stacktapeSharedZod11,
    "parameters": __stacktapeSharedZod71,
    "retryDuration": __stacktapeSharedZod86,
    "accessKey": __stacktapeSharedZod1 }) })
const __stacktapeSharedZod88 = z.literal("highlight")
const __stacktapeSharedZod89 = z.strictObject({
  "type": z.literal("datadog"),
  "properties": z.strictObject({
    "apiKey": __stacktapeSharedZod0,
    "endpointUrl": __stacktapeSharedZod1.default("https://aws-kinesis-http-intake.logs.datadoghq.com/v1/input") }) })
const __stacktapeSharedZod90 = z.union([__stacktapeSharedZod87, z.strictObject({
    "type": __stacktapeSharedZod88,
    "properties": z.strictObject({
      "projectId": __stacktapeSharedZod0,
      "endpointUrl": __stacktapeSharedZod1.default("https://pub.highlight.io/v1/logs/firehose") }) }), __stacktapeSharedZod89]).optional()
const __stacktapeSharedZod91 = z.enum(["infrequent-access","standard"]).optional().default("standard")
const __stacktapeSharedZod92 = __stacktapeSharedZod33.optional()
const __stacktapeSharedZod93 = z.array(z.strictObject({
  "key": __stacktapeSharedZod0,
  "value": __stacktapeSharedZod0 })).optional()
const __stacktapeSharedZod94 = z.array(z.strictObject({
  "includePattern": __stacktapeSharedZod0,
  "excludePattern": __stacktapeSharedZod1,
  "headers": __stacktapeSharedZod93,
  "tags": __stacktapeSharedZod93 })).optional()
const __stacktapeSharedZod95 = z.enum(["astro-static-website","gatsby-static-website","nuxt-static-website","single-page-app","static-website","sveltekit-static-website"]).optional()
const __stacktapeSharedZod96 = __stacktapeSharedZod6.optional()
const __stacktapeSharedZod97 = z.enum(["DEEP_ARCHIVE","GLACIER","INTELLIGENT_TIERING","ONEZONE_IA","STANDARD_IA"])
const __stacktapeSharedZod98 = z.array(z.union([z.strictObject({
    "type": z.literal("expiration"),
    "properties": z.strictObject({
      "daysAfterUpload": __stacktapeSharedZod15,
      "prefix": __stacktapeSharedZod1,
      "tags": __stacktapeSharedZod93 }) }), z.strictObject({
    "type": z.literal("non-current-version-expiration"),
    "properties": z.strictObject({
      "daysAfterVersioned": __stacktapeSharedZod15,
      "prefix": __stacktapeSharedZod1,
      "tags": __stacktapeSharedZod93 }) }), z.strictObject({
    "type": z.literal("class-transition"),
    "properties": z.strictObject({
      "daysAfterUpload": __stacktapeSharedZod15,
      "storageClass": __stacktapeSharedZod97,
      "prefix": __stacktapeSharedZod1,
      "tags": __stacktapeSharedZod93 }) }), z.strictObject({
    "type": z.literal("non-current-version-class-transition"),
    "properties": z.strictObject({
      "daysAfterVersioned": __stacktapeSharedZod15,
      "storageClass": __stacktapeSharedZod97,
      "prefix": __stacktapeSharedZod1,
      "tags": __stacktapeSharedZod93 }) }), z.strictObject({
    "type": z.literal("abort-incomplete-multipart-upload"),
    "properties": z.strictObject({
      "daysAfterInitiation": __stacktapeSharedZod15,
      "prefix": __stacktapeSharedZod1,
      "tags": __stacktapeSharedZod93 }) })])).optional()
const __stacktapeSharedZod99 = __stacktapeSharedZod19.default(31)
const __stacktapeSharedZod100 = __stacktapeSharedZod19.default(3600)
const __stacktapeSharedZod101 = z.enum(["1.0","2.0"]).optional()
const __stacktapeSharedZod102 = z.enum(["*","DELETE","GET","HEAD","OPTIONS","PATCH","POST","PUT"])
const __stacktapeSharedZod103 = z.array(__stacktapeSharedZod102).optional()
const __stacktapeSharedZod104 = z.strictObject({
  "enabled": __stacktapeSharedZod38,
  "cachingOptions": __stacktapeSharedZod46,
  "forwardingOptions": __stacktapeSharedZod47,
  "routeRewrites": __stacktapeSharedZod57,
  "customDomains": __stacktapeSharedZod58,
  "edgeFunctions": __stacktapeSharedZod56,
  "cloudfrontPriceClass": __stacktapeSharedZod59,
  "defaultRoutePrefix": __stacktapeSharedZod1,
  "errorDocument": __stacktapeSharedZod60,
  "indexDocument": __stacktapeSharedZod61,
  "disableInvalidationAfterDeploy": __stacktapeSharedZod11,
  "useFirewall": __stacktapeSharedZod1 }).optional()
const __stacktapeSharedZod105 = z.strictObject({
  "thresholdMilliseconds": __stacktapeSharedZod15,
  "comparisonOperator": __stacktapeSharedZod64,
  "statistic": __stacktapeSharedZod62 })
const __stacktapeSharedZod106 = z.strictObject({
  "trigger": z.union([z.strictObject({
      "type": z.literal("http-api-gateway-error-rate"),
      "properties": __stacktapeSharedZod65 }), z.strictObject({
      "type": z.literal("http-api-gateway-latency"),
      "properties": __stacktapeSharedZod105 })]),
  "evaluation": __stacktapeSharedZod67,
  "notificationChannels": __stacktapeSharedZod73,
  "includeInHistory": __stacktapeSharedZod17,
  "description": __stacktapeSharedZod1 })
const __stacktapeSharedZod107 = z.literal("js-bundle")
const __stacktapeSharedZod108 = z.enum(["cjs","esm"]).optional()
const __stacktapeSharedZod109 = z.literal(16)
const __stacktapeSharedZod110 = z.union([__stacktapeSharedZod109, z.literal(17), z.literal(18), z.literal(19), z.literal(20), z.literal(21), z.literal(22), z.literal(23), z.literal(24), z.literal(25), z.literal(26)]).optional()
const __stacktapeSharedZod111 = z.literal("buildpack")
const __stacktapeSharedZod112 = z.union([z.strictObject({
    "type": __stacktapeSharedZod107,
    "properties": z.strictObject({
      "handlerFunction": __stacktapeSharedZod1,
      "keepSourceMapsInPackage": __stacktapeSharedZod11,
      "entryfilePath": __stacktapeSharedZod0,
      "includeFiles": __stacktapeSharedZod5,
      "excludeFiles": __stacktapeSharedZod5,
      "excludeDependencies": __stacktapeSharedZod5,
      "tsConfigPath": __stacktapeSharedZod1,
      "emitTsDecoratorMetadata": __stacktapeSharedZod10,
      "dependenciesToExcludeFromBundle": __stacktapeSharedZod5,
      "dependenciesToExcludeFromDeploymentPackage": __stacktapeSharedZod5,
      "outputModuleFormat": __stacktapeSharedZod108,
      "nodeVersion": __stacktapeSharedZod110,
      "disableSourceMaps": __stacktapeSharedZod10,
      "outputSourceMapsTo": __stacktapeSharedZod1,
      "minify": __stacktapeSharedZod17,
      "minifyIdentifiers": __stacktapeSharedZod11,
      "bundleAwsSdk": __stacktapeSharedZod11 }) }), z.strictObject({
    "type": __stacktapeSharedZod111,
    "properties": z.strictObject({
      "entryfilePath": __stacktapeSharedZod0,
      "handlerFunction": __stacktapeSharedZod1,
      "includeFiles": __stacktapeSharedZod5,
      "excludeFiles": __stacktapeSharedZod5,
      "python": z.strictObject({
        "packageManagerFile": __stacktapeSharedZod1,
        "uvOptionalDependencies": __stacktapeSharedZod5,
        "uvWithGroups": __stacktapeSharedZod5,
        "uvWithoutGroups": __stacktapeSharedZod5,
        "uvOnlyGroups": __stacktapeSharedZod5 }).optional(),
      "java": z.strictObject({
        "useMaven": __stacktapeSharedZod10,
        "packageManagerFile": __stacktapeSharedZod1 }).optional(),
      "dotnet": z.strictObject({
        "projectFile": __stacktapeSharedZod1 }).optional() }) }), z.strictObject({
    "type": z.literal("custom-artifact"),
    "properties": z.strictObject({
      "packagePath": __stacktapeSharedZod0,
      "handler": __stacktapeSharedZod0 }) })])
const __stacktapeSharedZod113 = z.array(z.strictObject({
  "headerName": __stacktapeSharedZod0,
  "values": __stacktapeSharedZod4 })).optional()
const __stacktapeSharedZod114 = z.array(z.strictObject({
  "paramName": __stacktapeSharedZod0,
  "values": __stacktapeSharedZod4 })).optional()
const __stacktapeSharedZod115 = z.strictObject({
  "type": __stacktapeSharedZod31,
  "properties": z.strictObject({
    "loadBalancerName": __stacktapeSharedZod0,
    "listenerPort": __stacktapeSharedZod19,
    "priority": __stacktapeSharedZod15,
    "paths": __stacktapeSharedZod5,
    "methods": __stacktapeSharedZod5,
    "hosts": __stacktapeSharedZod5,
    "headers": __stacktapeSharedZod113,
    "queryParams": __stacktapeSharedZod114,
    "sourceIps": __stacktapeSharedZod5 }) })
const __stacktapeSharedZod116 = z.enum(["earliest","latest"])
const __stacktapeSharedZod117 = __stacktapeSharedZod19.default(100)
const __stacktapeSharedZod118 = z.strictObject({
  "type": z.literal("kafka-topic"),
  "properties": z.union([z.strictObject({
      "kafkaClusterName": __stacktapeSharedZod0,
      "topicName": __stacktapeSharedZod0,
      "startFrom": __stacktapeSharedZod116,
      "batchSize": __stacktapeSharedZod117,
      "maxBatchWindowSeconds": __stacktapeSharedZod19,
      "consumerGroupId": __stacktapeSharedZod1 }), z.strictObject({
      "mskClusterArn": __stacktapeSharedZod0,
      "topicName": __stacktapeSharedZod0,
      "startFrom": __stacktapeSharedZod116,
      "batchSize": __stacktapeSharedZod117,
      "maxBatchWindowSeconds": __stacktapeSharedZod19,
      "consumerGroupId": __stacktapeSharedZod1 }), z.strictObject({
      "customKafkaConfiguration": z.strictObject({
        "bootstrapServers": __stacktapeSharedZod4,
        "topicName": __stacktapeSharedZod0,
        "authentication": z.union([z.strictObject({
            "type": z.enum(["BASIC_AUTH","SASL_SCRAM_256_AUTH","SASL_SCRAM_512_AUTH"]),
            "properties": z.strictObject({
              "authenticationSecretArn": __stacktapeSharedZod0 }) }), z.strictObject({
            "type": z.literal("MTLS"),
            "properties": z.strictObject({
              "clientCertificate": __stacktapeSharedZod0,
              "serverRootCaCertificate": __stacktapeSharedZod1 }) })]) }),
      "vpc": z.strictObject({
        "subnetIds": __stacktapeSharedZod4,
        "securityGroupIds": __stacktapeSharedZod4 }).optional(),
      "startFrom": __stacktapeSharedZod116,
      "batchSize": __stacktapeSharedZod117,
      "maxBatchWindowSeconds": __stacktapeSharedZod19,
      "consumerGroupId": __stacktapeSharedZod1 })]) })
const __stacktapeSharedZod119 = z.strictObject({
  "sqsQueueArn": __stacktapeSharedZod1,
  "sqsQueueName": __stacktapeSharedZod1 }).optional()
const __stacktapeSharedZod120 = z.strictObject({
  "type": z.literal("sns"),
  "properties": z.strictObject({
    "snsTopicName": __stacktapeSharedZod1,
    "snsTopicArn": __stacktapeSharedZod1,
    "filterPolicy": __stacktapeSharedZod96,
    "onDeliveryFailure": __stacktapeSharedZod119 }) })
const __stacktapeSharedZod121 = z.strictObject({
  "type": z.literal("sqs"),
  "properties": z.strictObject({
    "sqsQueueName": __stacktapeSharedZod1,
    "sqsQueueArn": __stacktapeSharedZod1,
    "batchSize": __stacktapeSharedZod21,
    "maxBatchWindowSeconds": __stacktapeSharedZod19,
    "reportBatchItemFailures": __stacktapeSharedZod11,
    "maximumConcurrency": __stacktapeSharedZod19 }) })
const __stacktapeSharedZod122 = z.literal("kinesis-stream")
const __stacktapeSharedZod123 = z.strictObject({
  "arn": __stacktapeSharedZod0,
  "type": z.enum(["sns","sqs"]) }).optional()
const __stacktapeSharedZod124 = z.strictObject({
  "type": __stacktapeSharedZod122,
  "properties": z.strictObject({
    "kinesisStreamName": __stacktapeSharedZod1,
    "streamArn": __stacktapeSharedZod1,
    "consumerArn": __stacktapeSharedZod1,
    "autoCreateConsumer": __stacktapeSharedZod10,
    "maxBatchWindowSeconds": __stacktapeSharedZod19,
    "batchSize": __stacktapeSharedZod117,
    "startingPosition": z.enum(["LATEST","TRIM_HORIZON"]).optional(),
    "maximumRetryAttempts": __stacktapeSharedZod19,
    "onFailure": __stacktapeSharedZod123,
    "parallelizationFactor": __stacktapeSharedZod19,
    "bisectBatchOnFunctionError": __stacktapeSharedZod10,
    "reportBatchItemFailures": __stacktapeSharedZod11 }) })
const __stacktapeSharedZod125 = z.strictObject({
  "type": z.literal("dynamo-db-stream"),
  "properties": z.strictObject({
    "streamArn": __stacktapeSharedZod0,
    "maxBatchWindowSeconds": __stacktapeSharedZod19,
    "batchSize": __stacktapeSharedZod117,
    "startingPosition": __stacktapeSharedZod1.default("TRIM_HORIZON"),
    "maximumRetryAttempts": __stacktapeSharedZod19,
    "onFailure": __stacktapeSharedZod123,
    "parallelizationFactor": __stacktapeSharedZod19,
    "bisectBatchOnFunctionError": __stacktapeSharedZod10,
    "reportBatchItemFailures": __stacktapeSharedZod11 }) })
const __stacktapeSharedZod126 = z.strictObject({
  "type": z.literal("s3"),
  "properties": z.strictObject({
    "bucketArn": __stacktapeSharedZod0,
    "s3EventType": z.enum(["s3:ObjectCreated:*","s3:ObjectCreated:CompleteMultipartUpload","s3:ObjectCreated:Copy","s3:ObjectCreated:Post","s3:ObjectCreated:Put","s3:ObjectRemoved:*","s3:ObjectRemoved:Delete","s3:ObjectRemoved:DeleteMarkerCreated","s3:ObjectRestore:*","s3:ObjectRestore:Completed","s3:ObjectRestore:Post","s3:ReducedRedundancyLostObject","s3:Replication:*","s3:Replication:OperationFailedReplication","s3:Replication:OperationMissedThreshold","s3:Replication:OperationNotTracked","s3:Replication:OperationReplicatedAfterThreshold"]),
    "filterRule": z.strictObject({
      "prefix": __stacktapeSharedZod1,
      "suffix": __stacktapeSharedZod1 }).optional() }) })
const __stacktapeSharedZod127 = z.strictObject({
  "inputPathsMap": __stacktapeSharedZod96,
  "inputTemplate": __stacktapeSharedZod6 }).optional()
const __stacktapeSharedZod128 = z.strictObject({
  "type": z.literal("schedule"),
  "properties": z.strictObject({
    "scheduleRate": __stacktapeSharedZod0,
    "enabled": __stacktapeSharedZod17,
    "input": __stacktapeSharedZod96,
    "inputPath": __stacktapeSharedZod1,
    "inputTransformer": __stacktapeSharedZod127 }) })
const __stacktapeSharedZod129 = z.strictObject({
  "type": z.literal("cloudwatch-alarm"),
  "properties": z.strictObject({
    "alarmName": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod130 = z.strictObject({
  "type": z.literal("cloudwatch-log"),
  "properties": z.strictObject({
    "logGroupArn": __stacktapeSharedZod0,
    "filter": __stacktapeSharedZod1 }) })
const __stacktapeSharedZod131 = z.literal("lambda")
const __stacktapeSharedZod132 = z.union([z.strictObject({
    "type": z.literal("cognito"),
    "properties": z.strictObject({
      "userPoolName": __stacktapeSharedZod0,
      "identitySources": __stacktapeSharedZod5 }) }), z.strictObject({
    "type": __stacktapeSharedZod131,
    "properties": z.strictObject({
      "functionName": __stacktapeSharedZod0,
      "iamResponse": __stacktapeSharedZod10,
      "identitySources": __stacktapeSharedZod5,
      "cacheResultSeconds": __stacktapeSharedZod19 }) }), __stacktapeSharedZod77]).optional()
const __stacktapeSharedZod133 = z.strictObject({
  "type": __stacktapeSharedZod49,
  "properties": z.strictObject({
    "httpApiGatewayName": __stacktapeSharedZod0,
    "method": __stacktapeSharedZod102,
    "path": __stacktapeSharedZod0,
    "authorizer": __stacktapeSharedZod132,
    "payloadFormat": __stacktapeSharedZod101 }) })
const __stacktapeSharedZod134 = z.literal("websocket-api-gateway")
const __stacktapeSharedZod135 = z.literal("event-bus")
const __stacktapeSharedZod136 = z.strictObject({
  "version": __stacktapeSharedZod96, "detail-type": __stacktapeSharedZod96,
  "source": __stacktapeSharedZod96,
  "account": __stacktapeSharedZod96,
  "region": __stacktapeSharedZod96,
  "resources": __stacktapeSharedZod96,
  "detail": __stacktapeSharedZod96, "replay-name": __stacktapeSharedZod96 })
const __stacktapeSharedZod137 = z.strictObject({
  "type": __stacktapeSharedZod135,
  "properties": z.strictObject({
    "eventBusArn": __stacktapeSharedZod1,
    "eventBusName": __stacktapeSharedZod1,
    "useDefaultBus": __stacktapeSharedZod10,
    "eventPattern": __stacktapeSharedZod136,
    "onDeliveryFailure": __stacktapeSharedZod119,
    "input": __stacktapeSharedZod96,
    "inputPath": __stacktapeSharedZod1,
    "inputTransformer": __stacktapeSharedZod127 }) })
const __stacktapeSharedZod138 = z.enum(["dotnet10","dotnet6","dotnet7","dotnet8","java11","java17","java21","java25","java8","java8.al2","nodejs18.x","nodejs20.x","nodejs22.x","nodejs24.x","nodejs26.x","provided.al2","provided.al2023","python3.10","python3.11","python3.12","python3.13","python3.14","python3.8","python3.9","ruby3.3","ruby3.4","ruby4.0"]).optional()
const __stacktapeSharedZod139 = z.enum(["arm64","x86_64"]).optional()
const __stacktapeSharedZod140 = __stacktapeSharedZod19.default(20)
const __stacktapeSharedZod141 = z.union([z.strictObject({
    "command": __stacktapeSharedZod0,
    "runWhenChanged": __stacktapeSharedZod5,
    "timeout": __stacktapeSharedZod19.default(3300),
    "container": __stacktapeSharedZod1 }), __stacktapeSharedZod0]).optional()
const __stacktapeSharedZod142 = __stacktapeSharedZod84.default(90)
const __stacktapeSharedZod143 = z.union([__stacktapeSharedZod87, z.strictObject({
    "type": __stacktapeSharedZod88,
    "properties": z.strictObject({
      "projectId": __stacktapeSharedZod0,
      "endpointUrl": __stacktapeSharedZod1 }) }), __stacktapeSharedZod89]).optional()
const __stacktapeSharedZod144 = z.strictObject({
  "disabled": __stacktapeSharedZod11,
  "retentionDays": __stacktapeSharedZod142,
  "logForwarding": __stacktapeSharedZod143,
  "logClass": __stacktapeSharedZod91 }).optional()
const __stacktapeSharedZod145 = z.strictObject({
  "type": z.literal("lambda-error-rate"),
  "properties": z.strictObject({
    "thresholdPercent": __stacktapeSharedZod15,
    "comparisonOperator": __stacktapeSharedZod63 }) })
const __stacktapeSharedZod146 = z.strictObject({
  "type": z.literal("lambda-duration"),
  "properties": __stacktapeSharedZod105 })
const __stacktapeSharedZod147 = z.union([__stacktapeSharedZod27, __stacktapeSharedZod9]).optional()
const __stacktapeSharedZod148 = __stacktapeSharedZod19.default(512)
const __stacktapeSharedZod149 = z.literal("efs")
const __stacktapeSharedZod150 = __stacktapeSharedZod1.default("/")
const __stacktapeSharedZod151 = z.strictObject({
  "type": z.literal("s3files"),
  "properties": z.strictObject({
    "accessPointArn": z.union([__stacktapeSharedZod0, z.strictObject({
        "Ref": __stacktapeSharedZod96,
        "Condition": __stacktapeSharedZod96, "Fn::And": __stacktapeSharedZod96, "Fn::Base64": __stacktapeSharedZod96, "Fn::Equals": __stacktapeSharedZod96, "Fn::FindInMap": __stacktapeSharedZod96, "Fn::GetAtt": __stacktapeSharedZod96, "Fn::GetAZs": __stacktapeSharedZod96, "Fn::If": __stacktapeSharedZod96, "Fn::ImportValue": __stacktapeSharedZod96, "Fn::Join": __stacktapeSharedZod96, "Fn::Not": __stacktapeSharedZod96, "Fn::Or": __stacktapeSharedZod96, "Fn::Select": __stacktapeSharedZod96, "Fn::Split": __stacktapeSharedZod96, "Fn::Sub": __stacktapeSharedZod96 })]),
    "mountPath": __stacktapeSharedZod0 }) })
const __stacktapeSharedZod152 = z.array(z.strictObject({
  "Sid": __stacktapeSharedZod1,
  "Effect": __stacktapeSharedZod1,
  "Action": __stacktapeSharedZod5,
  "Condition": __stacktapeSharedZod96,
  "Resource": __stacktapeSharedZod4 })).optional()
const __stacktapeSharedZod153 = __stacktapeSharedZod19.default(1024)
const __stacktapeSharedZod154 = z.enum(["nodejs22.x","nodejs24.x","nodejs26.x"]).optional().default("nodejs24.x")
const __stacktapeSharedZod155 = z.strictObject({
  "memory": __stacktapeSharedZod153,
  "timeout": __stacktapeSharedZod28,
  "joinDefaultVpc": __stacktapeSharedZod10,
  "logging": __stacktapeSharedZod144,
  "runtime": __stacktapeSharedZod154,
  "reservedConcurrency": __stacktapeSharedZod19 }).optional()
const __stacktapeSharedZod156 = z.strictObject({
  "command": __stacktapeSharedZod1,
  "workingDirectory": __stacktapeSharedZod1 }).optional()
const __stacktapeSharedZod157 = z.strictObject({
  "disableInvalidationAfterDeploy": __stacktapeSharedZod11,
  "defaultCachingOptions": __stacktapeSharedZod46,
  "pathCachingOverrides": z.array(z.strictObject({
    "path": __stacktapeSharedZod0,
    "cachingOptions": __stacktapeSharedZod45 })).optional(),
  "securityHeaders": __stacktapeSharedZod11,
  "responseHeadersPolicyId": __stacktapeSharedZod1 }).optional()
const __stacktapeSharedZod158 = z.strictObject({
  "appDirectory": __stacktapeSharedZod1,
  "buildCommand": __stacktapeSharedZod1,
  "environment": __stacktapeSharedZod16,
  "releaseCommand": __stacktapeSharedZod141,
  "customDomains": __stacktapeSharedZod58,
  "serverLambda": __stacktapeSharedZod155,
  "useFirewall": __stacktapeSharedZod1,
  "dev": __stacktapeSharedZod156,
  "fileOptions": __stacktapeSharedZod94,
  "cdn": __stacktapeSharedZod157,
  "connectTo": __stacktapeSharedZod5,
  "iamRoleStatements": __stacktapeSharedZod152 })
const __stacktapeSharedZod159 = z.strictObject({
  "disabled": __stacktapeSharedZod11,
  "retentionDays": __stacktapeSharedZod84,
  "logForwarding": __stacktapeSharedZod90,
  "logClass": __stacktapeSharedZod91 }).optional()
const __stacktapeSharedZod160 = z.strictObject({
  "type": __stacktapeSharedZod107,
  "properties": z.strictObject({
    "requiresGlibcBinaries": __stacktapeSharedZod10,
    "customDockerBuildCommands": __stacktapeSharedZod5,
    "runtime": z.enum(["bun","deno","node"]).optional(),
    "entryfilePath": __stacktapeSharedZod0,
    "includeFiles": __stacktapeSharedZod5,
    "excludeFiles": __stacktapeSharedZod5,
    "excludeDependencies": __stacktapeSharedZod5,
    "tsConfigPath": __stacktapeSharedZod1,
    "emitTsDecoratorMetadata": __stacktapeSharedZod10,
    "dependenciesToExcludeFromBundle": __stacktapeSharedZod5,
    "dependenciesToExcludeFromDeploymentPackage": __stacktapeSharedZod5,
    "outputModuleFormat": __stacktapeSharedZod108,
    "nodeVersion": __stacktapeSharedZod110,
    "disableSourceMaps": __stacktapeSharedZod10,
    "outputSourceMapsTo": __stacktapeSharedZod1,
    "minify": __stacktapeSharedZod17,
    "minifyIdentifiers": __stacktapeSharedZod11,
    "bundleAwsSdk": __stacktapeSharedZod11 }) })
const __stacktapeSharedZod161 = z.literal("prebuilt-image")
const __stacktapeSharedZod162 = z.literal("dockerfile")
const __stacktapeSharedZod163 = z.array(z.strictObject({
  "argName": __stacktapeSharedZod0,
  "value": __stacktapeSharedZod0 })).optional()
const __stacktapeSharedZod164 = z.strictObject({
  "type": __stacktapeSharedZod111,
  "properties": z.strictObject({
    "sourceDirectoryPath": __stacktapeSharedZod1,
    "startCommand": __stacktapeSharedZod1,
    "buildCommand": __stacktapeSharedZod1,
    "installCommand": __stacktapeSharedZod1,
    "packages": __stacktapeSharedZod8,
    "aptPackages": __stacktapeSharedZod5,
    "buildEnvironment": __stacktapeSharedZod16,
    "railpackConfig": __stacktapeSharedZod8 }) })
const __stacktapeSharedZod165 = z.array(z.strictObject({
  "name": __stacktapeSharedZod0,
  "valueFrom": __stacktapeSharedZod0 })).optional()
const __stacktapeSharedZod166 = z.enum(["grpc","http","http2"]).optional()
const __stacktapeSharedZod167 = z.literal("network-load-balancer")
const __stacktapeSharedZod168 = __stacktapeSharedZod19.default(4)
const __stacktapeSharedZod169 = z.enum(["HTTP","TCP"]).optional()
const __stacktapeSharedZod170 = z.union([__stacktapeSharedZod160, z.strictObject({
    "type": __stacktapeSharedZod161,
    "properties": z.strictObject({
      "repositoryCredentialsSecretArn": __stacktapeSharedZod1,
      "entryPoint": __stacktapeSharedZod5,
      "image": __stacktapeSharedZod0,
      "command": __stacktapeSharedZod5 }) }), z.strictObject({
    "type": __stacktapeSharedZod162,
    "properties": z.strictObject({
      "entryPoint": __stacktapeSharedZod5,
      "dockerfilePath": __stacktapeSharedZod1,
      "buildContextPath": __stacktapeSharedZod0,
      "buildArgs": __stacktapeSharedZod163,
      "command": __stacktapeSharedZod5 }) }), __stacktapeSharedZod164])
const __stacktapeSharedZod171 = z.array(z.strictObject({
  "containerName": __stacktapeSharedZod0,
  "condition": z.enum(["COMPLETE","HEALTHY","START","SUCCESS"]) })).optional()
const __stacktapeSharedZod172 = __stacktapeSharedZod19.default(3)
const __stacktapeSharedZod173 = z.strictObject({
  "healthCheckCommand": __stacktapeSharedZod4,
  "intervalSeconds": __stacktapeSharedZod28,
  "timeoutSeconds": __stacktapeSharedZod30,
  "retries": __stacktapeSharedZod172,
  "startPeriodSeconds": __stacktapeSharedZod19 }).optional()
const __stacktapeSharedZod174 = z.array(z.strictObject({
  "type": __stacktapeSharedZod149,
  "properties": z.strictObject({
    "efsFilesystemName": __stacktapeSharedZod0,
    "rootDirectory": __stacktapeSharedZod1,
    "mountPath": __stacktapeSharedZod0,
    "readOnly": __stacktapeSharedZod11 }) })).optional()
const __stacktapeSharedZod175 = z.strictObject({
  "cpu": z.union([z.literal(0.25), z.literal(0.5), __stacktapeSharedZod79, __stacktapeSharedZod109, __stacktapeSharedZod24, z.literal(4), z.literal(8)]).optional(),
  "memory": __stacktapeSharedZod19,
  "instanceTypes": __stacktapeSharedZod5,
  "enableWarmPool": __stacktapeSharedZod10,
  "architecture": __stacktapeSharedZod139,
  "useSpotInstances": z.union([z.strictObject({
      "onDemandInstances": __stacktapeSharedZod15 }), __stacktapeSharedZod9]).optional().default(false) })
const __stacktapeSharedZod176 = __stacktapeSharedZod19.default(80)
const __stacktapeSharedZod177 = z.strictObject({
  "minInstances": __stacktapeSharedZod26,
  "maxInstances": __stacktapeSharedZod26,
  "scalingPolicy": z.strictObject({
    "keepAvgCpuUtilizationUnder": __stacktapeSharedZod176,
    "keepAvgMemoryUtilizationUnder": __stacktapeSharedZod176 }).optional() }).optional()
const __stacktapeSharedZod178 = z.strictObject({
  "strategy": z.enum(["AllAtOnce","Canary10Percent15Minutes","Canary10Percent5Minutes","Linear10PercentEvery1Minutes","Linear10PercentEvery3Minutes"]),
  "beforeAllowTrafficFunction": __stacktapeSharedZod1,
  "afterTrafficShiftFunction": __stacktapeSharedZod1,
  "testListenerPort": __stacktapeSharedZod19 }).optional()
const __stacktapeSharedZod179 = __stacktapeSharedZod1.default("defdb")
const __stacktapeSharedZod180 = z.strictObject({
  "instanceSize": __stacktapeSharedZod0,
  "multiAz": __stacktapeSharedZod10 })
const __stacktapeSharedZod181 = z.union([z.strictObject({
    "type": z.enum(["aurora-mysql","aurora-postgresql"]),
    "properties": z.strictObject({
      "dbName": __stacktapeSharedZod179,
      "port": __stacktapeSharedZod19,
      "instances": z.array(z.strictObject({
        "instanceSize": __stacktapeSharedZod0 })),
      "version": __stacktapeSharedZod0,
      "disableAutoMinorVersionUpgrade": __stacktapeSharedZod11 }) }), z.strictObject({
    "type": z.enum(["aurora-mysql-serverless-v2","aurora-postgresql-serverless-v2"]),
    "properties": z.strictObject({
      "dbName": __stacktapeSharedZod179,
      "minCapacity": __stacktapeSharedZod20,
      "maxCapacity": __stacktapeSharedZod21,
      "serverlessReadersCount": __stacktapeSharedZod20,
      "version": __stacktapeSharedZod0,
      "disableAutoMinorVersionUpgrade": __stacktapeSharedZod11 }) }), z.strictObject({
    "type": z.enum(["mariadb","mysql","oracle-ee","oracle-se2","postgres","sqlserver-ee","sqlserver-ex","sqlserver-se","sqlserver-web"]),
    "properties": z.strictObject({
      "dbName": __stacktapeSharedZod1,
      "port": __stacktapeSharedZod19,
      "storage": z.strictObject({
        "initialSize": __stacktapeSharedZod140,
        "maxSize": __stacktapeSharedZod19.default(200) }).optional(),
      "primaryInstance": __stacktapeSharedZod180,
      "readReplicas": z.array(__stacktapeSharedZod180).optional(),
      "version": __stacktapeSharedZod0,
      "disableAutoMinorVersionUpgrade": __stacktapeSharedZod11 }) })])
const __stacktapeSharedZod182 = z.strictObject({
  "accessibilityMode": __stacktapeSharedZod3,
  "forceDisablePublicIp": __stacktapeSharedZod10,
  "whitelistedIps": __stacktapeSharedZod5 }).optional()
const __stacktapeSharedZod183 = z.literal("database-read-latency")
const __stacktapeSharedZod184 = z.strictObject({
  "thresholdSeconds": __stacktapeSharedZod15,
  "comparisonOperator": __stacktapeSharedZod64,
  "statistic": __stacktapeSharedZod62 })
const __stacktapeSharedZod185 = z.strictObject({
  "type": z.literal("database-write-latency"),
  "properties": __stacktapeSharedZod184 })
const __stacktapeSharedZod186 = z.strictObject({
  "type": z.literal("database-cpu-utilization"),
  "properties": z.strictObject({
    "thresholdPercent": __stacktapeSharedZod15,
    "comparisonOperator": __stacktapeSharedZod64,
    "statistic": __stacktapeSharedZod62 }) })
const __stacktapeSharedZod187 = z.strictObject({
  "thresholdMB": __stacktapeSharedZod15,
  "comparisonOperator": __stacktapeSharedZod64,
  "statistic": __stacktapeSharedZod62 })
const __stacktapeSharedZod188 = z.strictObject({
  "type": z.literal("database-free-storage"),
  "properties": __stacktapeSharedZod187 })
const __stacktapeSharedZod189 = z.strictObject({
  "type": z.literal("database-free-memory"),
  "properties": __stacktapeSharedZod187 })
const __stacktapeSharedZod190 = z.strictObject({
  "type": z.literal("database-connection-count"),
  "properties": z.strictObject({
    "thresholdCount": __stacktapeSharedZod15,
    "comparisonOperator": __stacktapeSharedZod64,
    "statistic": __stacktapeSharedZod62 }) })
const __stacktapeSharedZod191 = z.strictObject({
  "log_connections": __stacktapeSharedZod11,
  "log_disconnections": __stacktapeSharedZod11,
  "log_lock_waits": __stacktapeSharedZod11,
  "log_min_duration_statement": __stacktapeSharedZod19.default(10000),
  "log_statement": z.enum(["all","ddl","mod","none"]).optional() })
const __stacktapeSharedZod192 = z.array(z.enum(["CONNECT","QUERY","QUERY_DCL","QUERY_DDL","QUERY_DML","QUERY_DML_NO_SELECT"])).optional()
const __stacktapeSharedZod193 = z.strictObject({
  "remote": __stacktapeSharedZod11 }).optional()
const __stacktapeSharedZod194 = __stacktapeSharedZod175.optional()
const __stacktapeSharedZod195 = z.strictObject({
  "disabled": __stacktapeSharedZod11,
  "retentionDays": __stacktapeSharedZod142,
  "logForwarding": __stacktapeSharedZod90,
  "logClass": __stacktapeSharedZod91 }).optional()
const __stacktapeSharedZod196 = z.strictObject({
  "name": __stacktapeSharedZod0,
  "type": z.enum(["binary","number","string"]) })
const __stacktapeSharedZod197 = __stacktapeSharedZod196.optional()
const __stacktapeSharedZod198 = z.strictObject({
  "minUnits": __stacktapeSharedZod15,
  "maxUnits": __stacktapeSharedZod15,
  "keepUtilizationUnder": __stacktapeSharedZod15 }).optional()
const __stacktapeSharedZod199 = __stacktapeSharedZod1.default(".")
const __stacktapeSharedZod200 = z.strictObject({
  "command": __stacktapeSharedZod0,
  "workingDirectory": __stacktapeSharedZod199 }).optional()
const __stacktapeSharedZod201 = z.enum(["M10","M100","M140","M20","M200","M200 Low-CPU (R200)","M200_NVME","M30","M300","M300 Low-CPU (R300)","M40","M40 Low-CPU (R40)","M400 Low-CPU (R400)","M400_NVME","M40_NVME","M50","M50 Low-CPU (R50)","M50_NVME","M60","M60 Low-CPU (R60)","M60_NVME","M700 Low-CPU (R700)","M80","M80 Low-CPU (R80)","M80_NVME"]).optional()
const __stacktapeSharedZod202 = z.enum(["TCP","TLS"])
const __stacktapeSharedZod203 = __stacktapeSharedZod19.default(3000)
const __stacktapeSharedZod204 = z.strictObject({
  "disabled": __stacktapeSharedZod11,
  "retentionDays": __stacktapeSharedZod84,
  "logClass": __stacktapeSharedZod91 }).optional()
const __stacktapeSharedZod205 = z.array(z.strictObject({
  "containerType": z.enum(["always-running","run-on-init"]),
  "name": __stacktapeSharedZod0,
  "packaging": __stacktapeSharedZod170,
  "essential": __stacktapeSharedZod10,
  "logging": __stacktapeSharedZod144,
  "dependsOn": __stacktapeSharedZod171,
  "environment": __stacktapeSharedZod16,
  "secrets": __stacktapeSharedZod165,
  "internalHealthCheck": __stacktapeSharedZod173,
  "stopTimeout": __stacktapeSharedZod28,
  "volumeMounts": __stacktapeSharedZod174 })).optional()
const __stacktapeSharedZod206 = z.literal("redis")
const __stacktapeSharedZod207 = z.enum(["cache.m4.10xlarge","cache.m4.2xlarge","cache.m4.4xlarge","cache.m4.large","cache.m4.xlarge","cache.m5.12xlarge","cache.m5.24xlarge","cache.m5.2xlarge","cache.m5.4xlarge","cache.m5.large","cache.m5.xlarge","cache.m6g.12xlarge","cache.m6g.16xlarge","cache.m6g.2xlarge","cache.m6g.4xlarge","cache.m6g.8xlarge","cache.m6g.large","cache.m6g.xlarge","cache.m7g.12xlarge","cache.m7g.16xlarge","cache.m7g.2xlarge","cache.m7g.4xlarge","cache.m7g.8xlarge","cache.m7g.large","cache.m7g.xlarge","cache.r4.16xlarge","cache.r4.2xlarge","cache.r4.4xlarge","cache.r4.8xlarge","cache.r4.large","cache.r4.xlarge","cache.r5.12xlarge","cache.r5.24xlarge","cache.r5.2xlarge","cache.r5.4xlarge","cache.r5.large","cache.r5.xlarge","cache.r6g.12xlarge","cache.r6g.16xlarge","cache.r6g.2xlarge","cache.r6g.4xlarge","cache.r6g.8xlarge","cache.r6g.large","cache.r6g.xlarge","cache.r7g.12xlarge","cache.r7g.16xlarge","cache.r7g.2xlarge","cache.r7g.4xlarge","cache.r7g.8xlarge","cache.r7g.large","cache.r7g.xlarge","cache.t2.medium","cache.t2.micro","cache.t2.small","cache.t3.medium","cache.t3.micro","cache.t3.small","cache.t4g.medium","cache.t4g.micro","cache.t4g.small"])
const __stacktapeSharedZod208 = __stacktapeSharedZod19.default(6379)
const __stacktapeSharedZod209 = z.enum(["json","text"]).optional()
const __stacktapeSharedZod210 = z.strictObject({
  "appDirectory": __stacktapeSharedZod199,
  "buildCommand": __stacktapeSharedZod1,
  "environment": __stacktapeSharedZod16,
  "releaseCommand": __stacktapeSharedZod141,
  "customDomains": __stacktapeSharedZod58,
  "serverLambda": __stacktapeSharedZod155,
  "useFirewall": __stacktapeSharedZod1,
  "dev": __stacktapeSharedZod156,
  "fileOptions": __stacktapeSharedZod94,
  "cdn": __stacktapeSharedZod157,
  "connectTo": __stacktapeSharedZod5,
  "iamRoleStatements": __stacktapeSharedZod152 })
const __stacktapeSharedZod211 = __stacktapeSharedZod39.optional()
const __stacktapeSharedZod212 = z.union([__stacktapeSharedZod1, z.null().optional()]).optional()
const __stacktapeSharedZod213 = z.array(__stacktapeSharedZod6)
const __stacktapeSharedZod214 = __stacktapeSharedZod213.optional()
const __stacktapeSharedZod215 = z.object({
  "Comment": __stacktapeSharedZod1,
  "StartAt": __stacktapeSharedZod0,
  "States": __stacktapeSharedZod7 }).catchall(__stacktapeSharedZod6)
const __stacktapeSharedZod216 = z.array(z.object({
  "ErrorEquals": __stacktapeSharedZod4,
  "IntervalSeconds": __stacktapeSharedZod19,
  "MaxAttempts": __stacktapeSharedZod19,
  "BackoffRate": __stacktapeSharedZod19 }).catchall(__stacktapeSharedZod6)).optional()
const __stacktapeSharedZod217 = z.array(z.object({
  "ErrorEquals": __stacktapeSharedZod4,
  "Next": __stacktapeSharedZod0 }).catchall(__stacktapeSharedZod6)).optional()
const __stacktapeSharedZod218 = z.strictObject({
  "scriptPath": __stacktapeSharedZod0 })
const __stacktapeSharedZod219 = __stacktapeSharedZod19.default(2)
const __stacktapeSharedZod220 = z.enum(["Count","None"]).optional()
const __stacktapeSharedZod221 = z.strictObject({
  "discoveryUrl": __stacktapeSharedZod0,
  "allowedAudience": __stacktapeSharedZod5,
  "allowedClients": __stacktapeSharedZod5,
  "allowedScopes": __stacktapeSharedZod5 })
const __stacktapeSharedZod222 = z.strictObject({
  "Ref": __stacktapeSharedZod0 })
const __stacktapeSharedZod223 = z.strictObject({
  "Condition": __stacktapeSharedZod0 })
const __stacktapeSharedZod224 = z.tuple([__stacktapeSharedZod6,__stacktapeSharedZod6])
const __stacktapeSharedZod225 = z.strictObject({ "Fn::Equals": __stacktapeSharedZod224 })
const __stacktapeSharedZod226 = z.union([__stacktapeSharedZod223, __stacktapeSharedZod6, __stacktapeSharedZod225, z.strictObject({ "Fn::Not": z.tuple([__stacktapeSharedZod6]) }), z.strictObject({ "Fn::Or": __stacktapeSharedZod213 })])
const __stacktapeSharedZod227 = z.array(__stacktapeSharedZod226)
const __stacktapeSharedZod228 = z.strictObject({ "Fn::And": __stacktapeSharedZod227 })
const __stacktapeSharedZod229 = z.strictObject({ "Fn::Not": z.tuple([__stacktapeSharedZod226]) })
const __stacktapeSharedZod230 = z.strictObject({ "Fn::Or": __stacktapeSharedZod227 })
const __stacktapeSharedZod231 = z.strictObject({ "Fn::FindInMap": z.tuple([__stacktapeSharedZod6,__stacktapeSharedZod6,__stacktapeSharedZod6]) })
const __stacktapeSharedZod232 = z.strictObject({ "Fn::GetAtt": __stacktapeSharedZod224 })
const __stacktapeSharedZod233 = z.strictObject({ "Fn::GetAZs": __stacktapeSharedZod6 })
const __stacktapeSharedZod234 = z.strictObject({ "Fn::ImportValue": __stacktapeSharedZod6 })
const __stacktapeSharedZod235 = z.strictObject({ "Fn::Split": __stacktapeSharedZod224 })
const __stacktapeSharedZod236 = z.strictObject({ "Fn::If": z.tuple([__stacktapeSharedZod0,__stacktapeSharedZod6,__stacktapeSharedZod6]) })
const __stacktapeSharedZod237 = z.strictObject({ "Fn::Sub": z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod6, __stacktapeSharedZod231, __stacktapeSharedZod232, __stacktapeSharedZod233, __stacktapeSharedZod234, __stacktapeSharedZod6, __stacktapeSharedZod6, __stacktapeSharedZod235, __stacktapeSharedZod6, __stacktapeSharedZod236, z.tuple([__stacktapeSharedZod6,__stacktapeSharedZod7]), __stacktapeSharedZod0]) })
const __stacktapeSharedZod238 = z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod6, __stacktapeSharedZod231, __stacktapeSharedZod232, __stacktapeSharedZod233, __stacktapeSharedZod234, __stacktapeSharedZod6, __stacktapeSharedZod6, __stacktapeSharedZod235, __stacktapeSharedZod237, __stacktapeSharedZod236, z.union([__stacktapeSharedZod0, __stacktapeSharedZod15])])
const __stacktapeSharedZod239 = z.strictObject({ "Fn::Select": z.tuple([__stacktapeSharedZod238,z.union([__stacktapeSharedZod213, __stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod6, __stacktapeSharedZod231, __stacktapeSharedZod232, __stacktapeSharedZod233, __stacktapeSharedZod234, __stacktapeSharedZod6, __stacktapeSharedZod6, __stacktapeSharedZod235, __stacktapeSharedZod237, __stacktapeSharedZod236])]) })
const __stacktapeSharedZod240 = z.strictObject({ "Fn::Join": z.tuple([__stacktapeSharedZod6,z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod6, __stacktapeSharedZod231, __stacktapeSharedZod232, __stacktapeSharedZod233, __stacktapeSharedZod234, __stacktapeSharedZod6, __stacktapeSharedZod239, __stacktapeSharedZod235, __stacktapeSharedZod237, __stacktapeSharedZod236, z.array(__stacktapeSharedZod238)])]) })
const __stacktapeSharedZod241 = z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod6, __stacktapeSharedZod231, __stacktapeSharedZod232, __stacktapeSharedZod233, __stacktapeSharedZod234, __stacktapeSharedZod240, __stacktapeSharedZod239, __stacktapeSharedZod235, __stacktapeSharedZod237, __stacktapeSharedZod236, __stacktapeSharedZod0])
const __stacktapeSharedZod242 = z.strictObject({ "Fn::Base64": __stacktapeSharedZod241 })
const __stacktapeSharedZod243 = z.strictObject({ "Fn::FindInMap": z.tuple([__stacktapeSharedZod241,__stacktapeSharedZod241,__stacktapeSharedZod241]) })
const __stacktapeSharedZod244 = z.tuple([__stacktapeSharedZod241,__stacktapeSharedZod241])
const __stacktapeSharedZod245 = z.strictObject({ "Fn::GetAtt": __stacktapeSharedZod244 })
const __stacktapeSharedZod246 = z.strictObject({ "Fn::GetAZs": __stacktapeSharedZod241 })
const __stacktapeSharedZod247 = z.strictObject({ "Fn::ImportValue": __stacktapeSharedZod241 })
const __stacktapeSharedZod248 = z.strictObject({ "Fn::Split": __stacktapeSharedZod244 })
const __stacktapeSharedZod249 = z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod242, __stacktapeSharedZod243, __stacktapeSharedZod245, __stacktapeSharedZod246, __stacktapeSharedZod247, __stacktapeSharedZod240, __stacktapeSharedZod239, __stacktapeSharedZod248, __stacktapeSharedZod237, __stacktapeSharedZod236, __stacktapeSharedZod15]).optional()
const __stacktapeSharedZod250 = __stacktapeSharedZod241.optional()
const __stacktapeSharedZod251 = z.strictObject({
  "AutoScalingCreationPolicy": z.strictObject({
    "MinSuccessfulInstancesPercent": __stacktapeSharedZod249 }).optional(),
  "ResourceSignal": z.strictObject({
    "Count": __stacktapeSharedZod249,
    "Timeout": __stacktapeSharedZod250 }).optional() }).optional()
const __stacktapeSharedZod252 = z.enum(["Delete","Retain","RetainExceptOnCreate","Snapshot"]).optional()
const __stacktapeSharedZod253 = z.union([__stacktapeSharedZod4, __stacktapeSharedZod0]).optional()
const __stacktapeSharedZod254 = z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod242, __stacktapeSharedZod243, __stacktapeSharedZod245, __stacktapeSharedZod246, __stacktapeSharedZod247, __stacktapeSharedZod240, __stacktapeSharedZod239, __stacktapeSharedZod248, __stacktapeSharedZod237, __stacktapeSharedZod236, __stacktapeSharedZod9]).optional()
const __stacktapeSharedZod255 = z.strictObject({
  "AutoScalingReplacingUpdate": z.strictObject({
    "WillReplace": __stacktapeSharedZod254 }).optional(),
  "AutoScalingRollingUpdate": z.strictObject({
    "MaxBatchSize": __stacktapeSharedZod249,
    "MinInstancesInService": __stacktapeSharedZod249,
    "MinSuccessfulInstancesPercent": __stacktapeSharedZod249,
    "PauseTime": __stacktapeSharedZod250,
    "SuspendProcesses": z.union([__stacktapeSharedZod222, __stacktapeSharedZod223, __stacktapeSharedZod228, __stacktapeSharedZod225, __stacktapeSharedZod229, __stacktapeSharedZod230, __stacktapeSharedZod242, __stacktapeSharedZod243, __stacktapeSharedZod245, __stacktapeSharedZod246, __stacktapeSharedZod247, __stacktapeSharedZod240, __stacktapeSharedZod239, __stacktapeSharedZod248, __stacktapeSharedZod237, __stacktapeSharedZod236, z.array(__stacktapeSharedZod241)]).optional(),
    "WaitOnResourceSignals": __stacktapeSharedZod254 }).optional(),
  "AutoScalingScheduledAction": z.strictObject({
    "IgnoreUnmodifiedGroupSizeProperties": __stacktapeSharedZod254 }).optional(),
  "CodeDeployLambdaAliasUpdate": z.strictObject({
    "AfterAllowTrafficHook": __stacktapeSharedZod250,
    "ApplicationName": __stacktapeSharedZod241,
    "BeforeAllowTrafficHook": __stacktapeSharedZod250,
    "DeploymentGroupName": __stacktapeSharedZod241 }).optional(),
  "EnableVersionUpgrade": __stacktapeSharedZod254,
  "UseOnlineResharding": __stacktapeSharedZod254 }).optional()
const __stacktapeSharedZod256 = z.enum(["Delete","Retain","Snapshot"]).optional()
export const stacktapeConfigSchema: z.ZodType<Record<string, unknown>> = z.strictObject({
  "projectName": __stacktapeSharedZod1,
  "region": __stacktapeSharedZod2.optional(),
  "providerConfig": z.strictObject({
    "mongoDbAtlas": z.strictObject({
      "publicKey": __stacktapeSharedZod1,
      "privateKey": __stacktapeSharedZod1,
      "organizationId": __stacktapeSharedZod1,
      "accessibility": z.strictObject({
        "accessibilityMode": __stacktapeSharedZod3,
        "whitelistedIps": __stacktapeSharedZod5 }).optional() }).optional(),
    "upstash": z.strictObject({
      "accountEmail": __stacktapeSharedZod0,
      "apiKey": __stacktapeSharedZod0 }).optional() }).optional(),
  "variables": __stacktapeSharedZod8,
  "hooks": z.strictObject({
    "beforeDeploy": z.array(z.strictObject({
      "scriptName": __stacktapeSharedZod0,
      "skipOnCI": __stacktapeSharedZod11,
      "skipOnLocal": __stacktapeSharedZod11,
      "onFailure": __stacktapeSharedZod12 })).optional(),
    "afterDeploy": __stacktapeSharedZod13,
    "beforeDelete": __stacktapeSharedZod13,
    "afterDelete": __stacktapeSharedZod13,
    "beforeBucketSync": __stacktapeSharedZod13,
    "afterBucketSync": __stacktapeSharedZod13,
    "beforeDev": __stacktapeSharedZod13,
    "afterDev": __stacktapeSharedZod13 }).optional(),
  "scripts": z.record(__stacktapeSharedZod0, z.union([z.strictObject({
      "type": z.literal("local-script-with-bastion-tunneling"),
      "properties": z.strictObject({
        "bastionResource": __stacktapeSharedZod1,
        "executeScript": __stacktapeSharedZod1,
        "executeCommand": __stacktapeSharedZod1,
        "executeScripts": __stacktapeSharedZod5,
        "executeCommands": __stacktapeSharedZod5,
        "cwd": __stacktapeSharedZod1,
        "stdioMode": __stacktapeSharedZod14,
        "connectTo": __stacktapeSharedZod5,
        "environment": __stacktapeSharedZod16,
        "assumeRoleOfResource": __stacktapeSharedZod1 }) }), z.strictObject({
      "type": z.literal("bastion-script"),
      "properties": z.strictObject({
        "bastionResource": __stacktapeSharedZod1,
        "executeCommand": __stacktapeSharedZod1,
        "executeCommands": __stacktapeSharedZod5,
        "cwd": __stacktapeSharedZod1,
        "connectTo": __stacktapeSharedZod5,
        "environment": __stacktapeSharedZod16,
        "assumeRoleOfResource": __stacktapeSharedZod1 }) }), z.strictObject({
      "type": z.literal("local-script"),
      "properties": z.strictObject({
        "executeScript": __stacktapeSharedZod1,
        "executeCommand": __stacktapeSharedZod1,
        "executeScripts": __stacktapeSharedZod5,
        "executeCommands": __stacktapeSharedZod5,
        "cwd": __stacktapeSharedZod1,
        "stdioMode": __stacktapeSharedZod14,
        "connectTo": __stacktapeSharedZod5,
        "environment": __stacktapeSharedZod16,
        "assumeRoleOfResource": __stacktapeSharedZod1 }) })])).optional(),
  "directives": z.array(z.strictObject({
    "name": __stacktapeSharedZod0,
    "filePath": __stacktapeSharedZod0 })).optional(),
  "deploymentConfig": z.strictObject({
    "securityScanning": __stacktapeSharedZod18,
    "errorTracking": __stacktapeSharedZod18,
    "terminationProtection": __stacktapeSharedZod11,
    "cloudformationRoleArn": __stacktapeSharedZod1,
    "triggerRollbackOnAlarms": __stacktapeSharedZod5,
    "monitoringTimeAfterDeploymentInMinutes": __stacktapeSharedZod20,
    "autoRollback": __stacktapeSharedZod11,
    "publishEventsToArn": __stacktapeSharedZod5,
    "previousVersionsToKeep": __stacktapeSharedZod21,
    "disableS3TransferAcceleration": __stacktapeSharedZod11 }).optional(),
  "stackConfig": z.strictObject({
    "outputs": z.array(z.strictObject({
      "name": __stacktapeSharedZod0,
      "value": __stacktapeSharedZod0,
      "description": __stacktapeSharedZod1,
      "export": __stacktapeSharedZod11 })).optional(),
    "tags": __stacktapeSharedZod22,
    "disableStackInfoSaving": __stacktapeSharedZod11,
    "stackInfoDirectory": __stacktapeSharedZod1,
    "vpc": z.strictObject({
      "reuseVpc": z.strictObject({
        "projectName": __stacktapeSharedZod1,
        "stage": __stacktapeSharedZod1,
        "vpcId": __stacktapeSharedZod1 }).optional(),
      "shared": __stacktapeSharedZod10 }).optional(),
    "nat": z.union([z.strictObject({
        "type": __stacktapeSharedZod23,
        "instanceSize": __stacktapeSharedZod1.default("t4g.nano"),
        "availabilityZones": z.union([__stacktapeSharedZod24, __stacktapeSharedZod25]).optional().default(2) }), __stacktapeSharedZod23]).optional(),
    "tracing": __stacktapeSharedZod27.optional(),
    "stageType": z.enum(["non-production","production"]).optional(),
    "sleep": z.union([z.strictObject({
        "awakeHours": z.strictObject({
          "timezone": __stacktapeSharedZod0,
          "days": z.array(z.enum(["friday","monday","saturday","sunday","thursday","tuesday","wednesday"])).optional().default(["monday","tuesday","wednesday","thursday","friday"]),
          "from": __stacktapeSharedZod0,
          "to": __stacktapeSharedZod0 }).optional(),
        "whenIdle": z.union([z.strictObject({
            "afterMinutes": __stacktapeSharedZod28 }), __stacktapeSharedZod9]).optional(),
        "keepAwake": __stacktapeSharedZod5 }), __stacktapeSharedZod29]).optional(),
    "spendProtection": z.strictObject({
      "alarm": z.union([z.strictObject({
          "timesNormal": __stacktapeSharedZod30,
          "minimumUsdPerHour": __stacktapeSharedZod26 }), __stacktapeSharedZod9]).optional().default(true),
      "stop": z.enum(["ask","automatic","never"]).optional() }).optional() }).optional(),
  "resources": z.record(__stacktapeSharedZod0, z.union([z.strictObject({
      "type": __stacktapeSharedZod31,
      "properties": z.strictObject({
        "interface": __stacktapeSharedZod32,
        "customDomains": __stacktapeSharedZod35,
        "listeners": z.array(z.strictObject({
          "protocol": __stacktapeSharedZod36,
          "port": __stacktapeSharedZod15,
          "customCertificateArns": __stacktapeSharedZod5,
          "whitelistIps": __stacktapeSharedZod5,
          "defaultAction": z.strictObject({
            "type": z.literal("redirect"),
            "properties": z.strictObject({
              "path": __stacktapeSharedZod1,
              "query": __stacktapeSharedZod1,
              "port": __stacktapeSharedZod19,
              "host": __stacktapeSharedZod1,
              "protocol": __stacktapeSharedZod37,
              "statusCode": z.enum(["HTTP_301","HTTP_302"]) }) }).optional() })).optional(),
        "cdn": z.strictObject({
          "listenerPort": __stacktapeSharedZod19,
          "originDomainName": __stacktapeSharedZod1,
          "enabled": __stacktapeSharedZod38,
          "cachingOptions": __stacktapeSharedZod46,
          "forwardingOptions": __stacktapeSharedZod47,
          "routeRewrites": __stacktapeSharedZod57,
          "customDomains": __stacktapeSharedZod58,
          "edgeFunctions": __stacktapeSharedZod56,
          "cloudfrontPriceClass": __stacktapeSharedZod59,
          "defaultRoutePrefix": __stacktapeSharedZod1,
          "errorDocument": __stacktapeSharedZod60,
          "indexDocument": __stacktapeSharedZod61,
          "disableInvalidationAfterDeploy": __stacktapeSharedZod11,
          "useFirewall": __stacktapeSharedZod1 }).optional(),
        "alarms": z.array(__stacktapeSharedZod74).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5,
        "useFirewall": __stacktapeSharedZod1 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod76,
      "properties": z.strictObject({
        "authentication": z.union([__stacktapeSharedZod77, z.strictObject({
            "type": __stacktapeSharedZod78,
            "properties": z.strictObject({
              "userAuthPoolName": __stacktapeSharedZod0 }) }), z.strictObject({
            "type": z.literal("api-key"),
            "properties": z.strictObject({
              "expiresAt": __stacktapeSharedZod0 }) })]),
        "schemaFilePath": __stacktapeSharedZod1,
        "logging": z.strictObject({
          "disabled": __stacktapeSharedZod11,
          "fieldLogLevel": z.enum(["all","error"]).optional().default("error"),
          "includeVerboseContent": __stacktapeSharedZod11,
          "retentionDays": __stacktapeSharedZod85,
          "logForwarding": __stacktapeSharedZod90,
          "logClass": __stacktapeSharedZod91 }).optional(),
        "queryDepthLimit": __stacktapeSharedZod21,
        "resolverCountLimit": __stacktapeSharedZod19.default(1000),
        "introspectionEnabled": __stacktapeSharedZod17,
        "xrayEnabled": __stacktapeSharedZod11,
        "customDomain": __stacktapeSharedZod92 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod54,
      "properties": z.strictObject({
        "directoryUpload": z.strictObject({
          "directoryPath": __stacktapeSharedZod0,
          "fileOptions": __stacktapeSharedZod94,
          "excludeFilesPatterns": __stacktapeSharedZod5,
          "headersPreset": __stacktapeSharedZod95,
          "disableS3TransferAcceleration": __stacktapeSharedZod11 }).optional(),
        "accessibility": z.strictObject({
          "accessibilityMode": z.enum(["private","public-read","public-read-write"]),
          "accessPolicyStatements": z.array(z.strictObject({
            "Principal": __stacktapeSharedZod6,
            "Sid": __stacktapeSharedZod1,
            "Effect": __stacktapeSharedZod1.default("Allow"),
            "Action": __stacktapeSharedZod5,
            "Condition": __stacktapeSharedZod96,
            "Resource": __stacktapeSharedZod4 })).optional() }).optional(),
        "cors": z.strictObject({
          "enabled": __stacktapeSharedZod9,
          "corsRules": z.array(z.strictObject({
            "allowedOrigins": __stacktapeSharedZod5,
            "allowedHeaders": __stacktapeSharedZod5,
            "allowedMethods": z.array(z.enum(["*","DELETE","GET","HEAD","PATCH","POST","PUT"])).optional(),
            "exposedResponseHeaders": __stacktapeSharedZod5,
            "maxAge": __stacktapeSharedZod19 })).optional() }).optional(),
        "versioning": __stacktapeSharedZod10,
        "encryption": __stacktapeSharedZod10,
        "lifecycleRules": __stacktapeSharedZod98,
        "enableEventBusNotifications": __stacktapeSharedZod11,
        "cdn": z.strictObject({
          "rewriteRoutesForSinglePageApp": __stacktapeSharedZod10,
          "disableUrlNormalization": __stacktapeSharedZod11,
          "enabled": __stacktapeSharedZod38,
          "cachingOptions": __stacktapeSharedZod46,
          "forwardingOptions": __stacktapeSharedZod47,
          "routeRewrites": __stacktapeSharedZod57,
          "customDomains": __stacktapeSharedZod58,
          "edgeFunctions": __stacktapeSharedZod56,
          "cloudfrontPriceClass": __stacktapeSharedZod59,
          "defaultRoutePrefix": __stacktapeSharedZod1,
          "errorDocument": __stacktapeSharedZod60,
          "indexDocument": __stacktapeSharedZod61,
          "disableInvalidationAfterDeploy": __stacktapeSharedZod11,
          "useFirewall": __stacktapeSharedZod1 }).optional() }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod78,
      "properties": z.strictObject({
        "allowOnlyAdminsToCreateAccount": __stacktapeSharedZod11,
        "unusedAccountValidityDays": __stacktapeSharedZod99,
        "requireEmailVerification": __stacktapeSharedZod10,
        "requirePhoneNumberVerification": __stacktapeSharedZod10,
        "enableHostedUi": __stacktapeSharedZod10,
        "hostedUiDomainPrefix": __stacktapeSharedZod1,
        "hostedUiCSS": __stacktapeSharedZod1,
        "hooks": z.strictObject({
          "customMessage": __stacktapeSharedZod1,
          "postAuthentication": __stacktapeSharedZod1,
          "postConfirmation": __stacktapeSharedZod1,
          "preAuthentication": __stacktapeSharedZod1,
          "preSignUp": __stacktapeSharedZod1,
          "preTokenGeneration": __stacktapeSharedZod1,
          "userMigration": __stacktapeSharedZod1,
          "createAuthChallenge": __stacktapeSharedZod1,
          "defineAuthChallenge": __stacktapeSharedZod1,
          "verifyAuthChallengeResponse": __stacktapeSharedZod1 }).optional(),
        "emailConfiguration": z.strictObject({
          "sesAddressArn": __stacktapeSharedZod1,
          "from": __stacktapeSharedZod1,
          "replyToEmailAddress": __stacktapeSharedZod1 }).optional(),
        "inviteMessageConfig": z.strictObject({
          "emailMessage": __stacktapeSharedZod1,
          "emailSubject": __stacktapeSharedZod1,
          "smsMessage": __stacktapeSharedZod1 }).optional(),
        "userVerificationType": z.enum(["email-code","email-link","none","sms"]).optional(),
        "userVerificationMessageConfig": z.strictObject({
          "emailMessageUsingCode": __stacktapeSharedZod1,
          "emailMessageUsingLink": __stacktapeSharedZod1,
          "emailSubjectUsingCode": __stacktapeSharedZod1,
          "emailSubjectUsingLink": __stacktapeSharedZod1,
          "smsMessage": __stacktapeSharedZod1 }).optional(),
        "mfaConfiguration": z.strictObject({
          "status": z.enum(["OFF","ON","OPTIONAL"]).optional(),
          "enabledTypes": z.array(z.enum(["EMAIL_OTP","SMS","SOFTWARE_TOKEN"])).optional() }).optional(),
        "passwordPolicy": z.strictObject({
          "minimumLength": __stacktapeSharedZod19,
          "requireLowercase": __stacktapeSharedZod10,
          "requireNumbers": __stacktapeSharedZod10,
          "requireSymbols": __stacktapeSharedZod10,
          "requireUppercase": __stacktapeSharedZod10,
          "temporaryPasswordValidityDays": __stacktapeSharedZod19 }).optional(),
        "schema": z.array(z.strictObject({
          "name": __stacktapeSharedZod1,
          "attributeDataType": __stacktapeSharedZod1,
          "developerOnlyAttribute": __stacktapeSharedZod10,
          "mutable": __stacktapeSharedZod10,
          "required": __stacktapeSharedZod10,
          "numberMaxValue": __stacktapeSharedZod19,
          "numberMinValue": __stacktapeSharedZod19,
          "stringMaxLength": __stacktapeSharedZod19,
          "stringMinLength": __stacktapeSharedZod19 })).optional(),
        "allowPhoneNumberAsUserName": __stacktapeSharedZod17,
        "allowEmailAsUserName": __stacktapeSharedZod17,
        "accessTokenValiditySeconds": __stacktapeSharedZod100,
        "idTokenValiditySeconds": __stacktapeSharedZod100,
        "refreshTokenValidityDays": __stacktapeSharedZod28,
        "allowedOAuthFlows": z.array(z.enum(["client_credentials","code","implicit"])).optional(),
        "allowedOAuthScopes": __stacktapeSharedZod5,
        "callbackURLs": __stacktapeSharedZod5,
        "logoutURLs": __stacktapeSharedZod5,
        "identityProviders": z.array(z.strictObject({
          "type": z.enum(["Facebook","Google","LoginWithAmazon","OIDC","SAML","SignInWithApple"]),
          "clientId": __stacktapeSharedZod0,
          "clientSecret": __stacktapeSharedZod0,
          "attributeMapping": __stacktapeSharedZod71,
          "authorizeScopes": __stacktapeSharedZod5,
          "providerDetails": __stacktapeSharedZod8 })).optional(),
        "useFirewall": __stacktapeSharedZod1,
        "customDomain": __stacktapeSharedZod92,
        "generateClientSecret": __stacktapeSharedZod11,
        "allowOnlyExternalIdentityProviders": __stacktapeSharedZod11,
        "allowedAuthFlows": z.array(z.enum(["ALLOW_ADMIN_USER_PASSWORD_AUTH","ALLOW_CUSTOM_AUTH","ALLOW_REFRESH_TOKEN_AUTH","ALLOW_USER_AUTH","ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"])).optional(),
        "readAttributes": __stacktapeSharedZod5,
        "writeAttributes": __stacktapeSharedZod5 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod49,
      "properties": z.strictObject({
        "payloadFormat": __stacktapeSharedZod101,
        "cors": z.strictObject({
          "enabled": __stacktapeSharedZod38,
          "allowedOrigins": __stacktapeSharedZod5.default(["*"]),
          "allowedHeaders": __stacktapeSharedZod5,
          "allowedMethods": __stacktapeSharedZod103,
          "allowCredentials": __stacktapeSharedZod10,
          "exposedResponseHeaders": __stacktapeSharedZod5,
          "maxAge": __stacktapeSharedZod19 }).optional(),
        "logging": z.strictObject({
          "disabled": __stacktapeSharedZod11,
          "format": z.enum(["CLF","CSV","JSON","XML"]).optional(),
          "retentionDays": __stacktapeSharedZod85,
          "logForwarding": __stacktapeSharedZod90,
          "logClass": __stacktapeSharedZod91 }).optional(),
        "customDomains": __stacktapeSharedZod58,
        "cdn": __stacktapeSharedZod104,
        "alarms": z.array(__stacktapeSharedZod106).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod51,
      "properties": z.strictObject({
        "packaging": __stacktapeSharedZod112,
        "events": z.array(z.union([__stacktapeSharedZod115, __stacktapeSharedZod118, __stacktapeSharedZod120, __stacktapeSharedZod121, __stacktapeSharedZod124, __stacktapeSharedZod125, __stacktapeSharedZod126, __stacktapeSharedZod128, __stacktapeSharedZod129, __stacktapeSharedZod130, __stacktapeSharedZod133, z.strictObject({
            "type": __stacktapeSharedZod76,
            "properties": z.strictObject({
              "appsyncApiName": __stacktapeSharedZod0,
              "field": __stacktapeSharedZod0 }) }), z.strictObject({
            "type": __stacktapeSharedZod134,
            "properties": z.strictObject({
              "websocketApiGatewayName": __stacktapeSharedZod0,
              "routeKey": __stacktapeSharedZod0,
              "authorizer": z.union([__stacktapeSharedZod77, z.strictObject({
                  "type": __stacktapeSharedZod131,
                  "properties": z.strictObject({
                    "functionName": __stacktapeSharedZod0,
                    "identitySources": __stacktapeSharedZod5.default(["route.request.header.Authorization"]) }) })]).optional(),
              "returnResponse": __stacktapeSharedZod11 }) }), __stacktapeSharedZod137])).optional(),
        "environment": __stacktapeSharedZod16,
        "runtime": __stacktapeSharedZod138,
        "architecture": __stacktapeSharedZod139,
        "memory": __stacktapeSharedZod19,
        "timeout": __stacktapeSharedZod140,
        "joinDefaultVpc": __stacktapeSharedZod11,
        "releaseCommand": __stacktapeSharedZod141,
        "tags": __stacktapeSharedZod22,
        "destinations": z.strictObject({
          "onSuccess": __stacktapeSharedZod1,
          "onFailure": __stacktapeSharedZod1 }).optional(),
        "logging": __stacktapeSharedZod144,
        "provisionedConcurrency": __stacktapeSharedZod19,
        "reservedConcurrency": __stacktapeSharedZod19,
        "layers": __stacktapeSharedZod5,
        "deployment": z.strictObject({
          "strategy": z.enum(["AllAtOnce","Canary10Percent10Minutes","Canary10Percent15Minutes","Canary10Percent30Minutes","Canary10Percent5Minutes","Linear10PercentEvery10Minutes","Linear10PercentEvery1Minute","Linear10PercentEvery2Minutes","Linear10PercentEvery3Minutes"]),
          "beforeAllowTrafficFunction": __stacktapeSharedZod1,
          "afterTrafficShiftFunction": __stacktapeSharedZod1 }).optional(),
        "alarms": z.array(z.strictObject({
          "trigger": z.union([__stacktapeSharedZod145, __stacktapeSharedZod146]),
          "evaluation": __stacktapeSharedZod67,
          "notificationChannels": __stacktapeSharedZod73,
          "includeInHistory": __stacktapeSharedZod17,
          "description": __stacktapeSharedZod1 })).optional(),
        "tracing": __stacktapeSharedZod147,
        "disabledGlobalAlarms": __stacktapeSharedZod5,
        "url": z.strictObject({
          "enabled": __stacktapeSharedZod9,
          "cors": z.strictObject({
            "enabled": __stacktapeSharedZod9,
            "allowedOrigins": __stacktapeSharedZod5.default(["*"]),
            "allowedHeaders": __stacktapeSharedZod5,
            "allowedMethods": __stacktapeSharedZod103,
            "allowCredentials": __stacktapeSharedZod10,
            "exposedResponseHeaders": __stacktapeSharedZod5,
            "maxAge": __stacktapeSharedZod19 }).optional(),
          "authMode": z.enum(["AWS_IAM","NONE"]).optional(),
          "responseStreamEnabled": __stacktapeSharedZod10 }).optional(),
        "cdn": __stacktapeSharedZod104,
        "storage": __stacktapeSharedZod148,
        "volumeMounts": z.array(z.union([z.strictObject({
            "type": __stacktapeSharedZod149,
            "properties": z.strictObject({
              "efsFilesystemName": __stacktapeSharedZod0,
              "rootDirectory": __stacktapeSharedZod150,
              "mountPath": __stacktapeSharedZod0 }) }), __stacktapeSharedZod151])).optional(),
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("astro-web"),
      "properties": __stacktapeSharedZod158,
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("aws-cdk-construct"),
      "properties": z.strictObject({
        "entryfilePath": __stacktapeSharedZod0,
        "exportName": __stacktapeSharedZod1,
        "constructProperties": __stacktapeSharedZod96 }).optional() }), z.strictObject({
      "type": z.literal("bastion"),
      "properties": z.strictObject({
        "instanceSize": __stacktapeSharedZod1.default("t3.micro"),
        "runCommandsAtLaunch": __stacktapeSharedZod5,
        "logging": z.strictObject({
          "messages": z.strictObject({
            "disabled": __stacktapeSharedZod11,
            "retentionDays": __stacktapeSharedZod84,
            "logForwarding": __stacktapeSharedZod143,
            "logClass": __stacktapeSharedZod91 }).optional(),
          "secure": __stacktapeSharedZod159,
          "audit": __stacktapeSharedZod159 }).optional() }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("batch-job"),
      "properties": z.strictObject({
        "container": z.strictObject({
          "packaging": z.union([__stacktapeSharedZod160, z.strictObject({
              "type": __stacktapeSharedZod161,
              "properties": z.strictObject({
                "image": __stacktapeSharedZod0,
                "command": __stacktapeSharedZod5 }) }), z.strictObject({
              "type": __stacktapeSharedZod162,
              "properties": z.strictObject({
                "dockerfilePath": __stacktapeSharedZod1,
                "buildContextPath": __stacktapeSharedZod0,
                "buildArgs": __stacktapeSharedZod163,
                "command": __stacktapeSharedZod5 }) }), __stacktapeSharedZod164]),
          "environment": __stacktapeSharedZod16,
          "secrets": __stacktapeSharedZod165 }),
        "resources": z.strictObject({
          "cpu": __stacktapeSharedZod15,
          "memory": __stacktapeSharedZod15,
          "gpu": __stacktapeSharedZod19 }),
        "timeout": __stacktapeSharedZod19,
        "useSpotInstances": __stacktapeSharedZod11,
        "logging": __stacktapeSharedZod144,
        "retryConfig": z.strictObject({
          "attempts": __stacktapeSharedZod26,
          "retryIntervalSeconds": __stacktapeSharedZod20,
          "retryIntervalMultiplier": __stacktapeSharedZod26 }).optional(),
        "events": z.array(z.union([__stacktapeSharedZod115, __stacktapeSharedZod120, __stacktapeSharedZod121, __stacktapeSharedZod124, __stacktapeSharedZod125, __stacktapeSharedZod126, __stacktapeSharedZod128, __stacktapeSharedZod130, __stacktapeSharedZod133, __stacktapeSharedZod137])).optional(),
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("multi-container-workload"),
      "properties": z.strictObject({
        "containers": z.array(z.strictObject({
          "events": z.array(z.union([z.strictObject({
              "type": __stacktapeSharedZod31,
              "properties": z.strictObject({
                "containerPort": __stacktapeSharedZod15,
                "loadBalancerName": __stacktapeSharedZod0,
                "listenerPort": __stacktapeSharedZod19,
                "priority": __stacktapeSharedZod15,
                "paths": __stacktapeSharedZod5,
                "methods": __stacktapeSharedZod5,
                "hosts": __stacktapeSharedZod5,
                "headers": __stacktapeSharedZod113,
                "queryParams": __stacktapeSharedZod114,
                "sourceIps": __stacktapeSharedZod5 }) }), z.strictObject({
              "type": __stacktapeSharedZod49,
              "properties": z.strictObject({
                "containerPort": __stacktapeSharedZod15,
                "httpApiGatewayName": __stacktapeSharedZod0,
                "method": __stacktapeSharedZod102,
                "path": __stacktapeSharedZod0,
                "authorizer": __stacktapeSharedZod132,
                "payloadFormat": __stacktapeSharedZod101 }) }), z.strictObject({
              "type": z.literal("workload-internal"),
              "properties": z.strictObject({
                "containerPort": __stacktapeSharedZod15 }) }), z.strictObject({
              "type": z.literal("service-connect"),
              "properties": z.strictObject({
                "containerPort": __stacktapeSharedZod15,
                "alias": __stacktapeSharedZod1,
                "protocol": __stacktapeSharedZod166 }) }), z.strictObject({
              "type": __stacktapeSharedZod167,
              "properties": z.strictObject({
                "containerPort": __stacktapeSharedZod15,
                "loadBalancerName": __stacktapeSharedZod0,
                "listenerPort": __stacktapeSharedZod15 }) })])).optional(),
          "loadBalancerHealthCheck": z.strictObject({
            "healthcheckPath": __stacktapeSharedZod150,
            "healthcheckInterval": __stacktapeSharedZod30,
            "healthcheckTimeout": __stacktapeSharedZod168,
            "healthCheckProtocol": __stacktapeSharedZod169,
            "healthCheckPort": __stacktapeSharedZod19 }).optional(),
          "name": __stacktapeSharedZod0,
          "packaging": __stacktapeSharedZod170,
          "essential": __stacktapeSharedZod10,
          "logging": __stacktapeSharedZod144,
          "dependsOn": __stacktapeSharedZod171,
          "environment": __stacktapeSharedZod16,
          "secrets": __stacktapeSharedZod165,
          "internalHealthCheck": __stacktapeSharedZod173,
          "stopTimeout": __stacktapeSharedZod28,
          "volumeMounts": __stacktapeSharedZod174 })),
        "resources": __stacktapeSharedZod175,
        "scaling": __stacktapeSharedZod177,
        "deployment": __stacktapeSharedZod178,
        "enableRemoteSessions": __stacktapeSharedZod10,
        "releaseCommand": __stacktapeSharedZod141,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod11,
        "tracing": __stacktapeSharedZod147,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("relational-database"),
      "properties": z.strictObject({
        "credentials": z.strictObject({
          "masterUserName": __stacktapeSharedZod1,
          "masterUserPassword": __stacktapeSharedZod0 }),
        "engine": __stacktapeSharedZod181,
        "accessibility": __stacktapeSharedZod182,
        "deletionProtection": z.union([__stacktapeSharedZod29, z.literal("production"), __stacktapeSharedZod39]).optional().default(false),
        "automatedBackupRetentionDays": __stacktapeSharedZod26,
        "preferredMaintenanceWindow": __stacktapeSharedZod1,
        "alarms": z.array(z.strictObject({
          "trigger": z.union([z.strictObject({
              "type": __stacktapeSharedZod183,
              "properties": z.strictObject({
                "thresholdSeconds": __stacktapeSharedZod15,
                "comparisonOperator": __stacktapeSharedZod63,
                "statistic": __stacktapeSharedZod62 }) }), __stacktapeSharedZod185, __stacktapeSharedZod186, __stacktapeSharedZod188, __stacktapeSharedZod189, __stacktapeSharedZod190]),
          "evaluation": __stacktapeSharedZod67,
          "notificationChannels": __stacktapeSharedZod73,
          "includeInHistory": __stacktapeSharedZod17,
          "description": __stacktapeSharedZod1 })).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5,
        "logging": z.strictObject({
          "disabled": __stacktapeSharedZod11,
          "retentionDays": __stacktapeSharedZod142,
          "logTypes": __stacktapeSharedZod5,
          "engineSpecificOptions": z.union([__stacktapeSharedZod191, z.strictObject({
              "server_audit_events": __stacktapeSharedZod192.default(["QUERY_DDL"]),
              "long_query_time": __stacktapeSharedZod21 })]).optional(),
          "logForwarding": __stacktapeSharedZod90,
          "logClass": __stacktapeSharedZod91 }).optional(),
        "dev": __stacktapeSharedZod193 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("convex"),
      "properties": z.strictObject({
        "appDirectory": __stacktapeSharedZod0,
        "functionsDeployment": z.strictObject({
          "enabled": __stacktapeSharedZod17,
          "command": __stacktapeSharedZod1,
          "workingDirectory": __stacktapeSharedZod1 }).optional(),
        "customDomains": z.strictObject({
          "cloud": __stacktapeSharedZod33,
          "site": __stacktapeSharedZod33,
          "dashboard": __stacktapeSharedZod92 }).optional(),
        "backend": z.strictObject({
          "resources": __stacktapeSharedZod194,
          "image": __stacktapeSharedZod1,
          "logging": __stacktapeSharedZod195,
          "enableRemoteSessions": __stacktapeSharedZod10 }).optional(),
        "dashboard": z.strictObject({
          "enabled": __stacktapeSharedZod17,
          "allowedIpRanges": __stacktapeSharedZod5,
          "resources": __stacktapeSharedZod194,
          "image": __stacktapeSharedZod1,
          "logging": __stacktapeSharedZod195 }).optional(),
        "database": z.strictObject({
          "engine": __stacktapeSharedZod181.optional(),
          "accessibility": __stacktapeSharedZod182,
          "automatedBackupRetentionDays": __stacktapeSharedZod19,
          "preferredMaintenanceWindow": __stacktapeSharedZod1,
          "logging": z.strictObject({
            "disabled": __stacktapeSharedZod11,
            "retentionDays": __stacktapeSharedZod142,
            "logTypes": __stacktapeSharedZod5,
            "engineSpecificOptions": z.union([__stacktapeSharedZod191, z.strictObject({
                "server_audit_events": __stacktapeSharedZod192.default(["QUERY_DDL"]),
                "long_query_time": __stacktapeSharedZod21 })]).optional(),
            "logForwarding": __stacktapeSharedZod90,
            "logClass": __stacktapeSharedZod91 }).optional() }).optional(),
        "storage": z.strictObject({
          "encryption": __stacktapeSharedZod17,
          "versioning": __stacktapeSharedZod11,
          "lifecycleRules": __stacktapeSharedZod98 }).optional(),
        "dev": __stacktapeSharedZod193,
        "deletionProtection": __stacktapeSharedZod11,
        "alarms": z.array(z.union([__stacktapeSharedZod74, z.strictObject({
            "trigger": z.union([z.strictObject({
                "type": __stacktapeSharedZod183,
                "properties": __stacktapeSharedZod184 }), __stacktapeSharedZod185, __stacktapeSharedZod186, __stacktapeSharedZod188, __stacktapeSharedZod189, __stacktapeSharedZod190]),
            "evaluation": __stacktapeSharedZod67,
            "notificationChannels": __stacktapeSharedZod73,
            "includeInHistory": __stacktapeSharedZod17,
            "description": __stacktapeSharedZod1 })])).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("custom-resource-definition"),
      "properties": z.strictObject({
        "packaging": __stacktapeSharedZod112,
        "environment": __stacktapeSharedZod16,
        "runtime": __stacktapeSharedZod138,
        "timeout": __stacktapeSharedZod172,
        "memory": __stacktapeSharedZod19,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("custom-resource-instance"),
      "properties": z.strictObject({
        "definitionName": __stacktapeSharedZod0,
        "resourceProperties": __stacktapeSharedZod7 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("deployment-script"),
      "properties": z.strictObject({
        "trigger": z.enum(["after:deploy","before:delete"]),
        "packaging": __stacktapeSharedZod112,
        "runtime": __stacktapeSharedZod138,
        "environment": __stacktapeSharedZod16,
        "parameters": __stacktapeSharedZod8,
        "memory": __stacktapeSharedZod19,
        "timeout": __stacktapeSharedZod172,
        "joinDefaultVpc": __stacktapeSharedZod10,
        "storage": __stacktapeSharedZod148,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("dynamo-db-table"),
      "properties": z.strictObject({
        "primaryKey": z.strictObject({
          "partitionKey": __stacktapeSharedZod196,
          "sortKey": __stacktapeSharedZod197 }),
        "provisionedThroughput": z.strictObject({
          "readUnits": __stacktapeSharedZod15,
          "writeUnits": __stacktapeSharedZod15,
          "writeScaling": __stacktapeSharedZod198,
          "readScaling": __stacktapeSharedZod198 }).optional(),
        "enablePointInTimeRecovery": __stacktapeSharedZod10,
        "streamType": z.enum(["KEYS_ONLY","NEW_AND_OLD_IMAGES","NEW_IMAGE","OLD_IMAGE"]).optional(),
        "secondaryIndexes": z.array(z.strictObject({
          "name": __stacktapeSharedZod0,
          "partitionKey": __stacktapeSharedZod196,
          "sortKey": __stacktapeSharedZod197,
          "projections": __stacktapeSharedZod5 })).optional(),
        "dev": __stacktapeSharedZod193 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("dsql-database"),
      "properties": z.strictObject({
        "deletionProtection": __stacktapeSharedZod11,
        "kmsKeyArn": __stacktapeSharedZod1 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("durable-workflow"),
      "properties": z.strictObject({
        "packaging": __stacktapeSharedZod112,
        "events": z.array(z.union([__stacktapeSharedZod118, __stacktapeSharedZod120, __stacktapeSharedZod121, __stacktapeSharedZod124, __stacktapeSharedZod125, __stacktapeSharedZod126, __stacktapeSharedZod128, __stacktapeSharedZod129, __stacktapeSharedZod130, __stacktapeSharedZod137])).optional(),
        "environment": __stacktapeSharedZod16,
        "runtime": z.enum(["nodejs22.x","nodejs24.x","python3.13","python3.14"]).optional(),
        "architecture": __stacktapeSharedZod139.default("x86_64"),
        "memory": __stacktapeSharedZod153,
        "timeout": __stacktapeSharedZod86,
        "runTimeout": __stacktapeSharedZod19.default(31622400),
        "historyRetentionDays": __stacktapeSharedZod19.default(14),
        "joinDefaultVpc": __stacktapeSharedZod11,
        "tags": __stacktapeSharedZod22,
        "logging": __stacktapeSharedZod195,
        "reservedConcurrency": __stacktapeSharedZod19,
        "layers": __stacktapeSharedZod5,
        "alarms": z.array(z.strictObject({
          "trigger": z.union([__stacktapeSharedZod145, __stacktapeSharedZod146, z.strictObject({
              "type": z.literal("durable-workflow-failed-runs") }), z.strictObject({
              "type": z.literal("durable-workflow-timed-out-runs") })]),
          "evaluation": __stacktapeSharedZod67,
          "notificationChannels": __stacktapeSharedZod73,
          "includeInHistory": __stacktapeSharedZod17,
          "description": __stacktapeSharedZod1 })).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5,
        "storage": __stacktapeSharedZod148,
        "volumeMounts": z.array(z.union([z.strictObject({
            "type": __stacktapeSharedZod149,
            "properties": z.strictObject({
              "efsFilesystemName": __stacktapeSharedZod0,
              "rootDirectory": __stacktapeSharedZod1,
              "mountPath": __stacktapeSharedZod0 }) }), __stacktapeSharedZod151])).optional(),
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("email-sender"),
      "properties": z.strictObject({
        "identity": __stacktapeSharedZod0,
        "manageIdentity": __stacktapeSharedZod17,
        "configurationSetName": __stacktapeSharedZod1 }) }), z.strictObject({
      "type": z.literal("edge-lambda-function"),
      "properties": z.strictObject({
        "packaging": __stacktapeSharedZod112,
        "runtime": z.enum(["nodejs18.x","nodejs20.x","nodejs22.x","nodejs24.x","python3.10","python3.11","python3.12","python3.13","python3.14","python3.8","python3.9"]).optional(),
        "memory": __stacktapeSharedZod19.default(128),
        "timeout": __stacktapeSharedZod172,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152,
        "logging": __stacktapeSharedZod144 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("efs-filesystem"),
      "properties": z.strictObject({
        "backupEnabled": __stacktapeSharedZod10,
        "throughputMode": z.enum(["bursting","elastic","provisioned"]).optional().default("elastic"),
        "provisionedThroughputInMibps": __stacktapeSharedZod19 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod135,
      "properties": z.strictObject({
        "eventSourceName": __stacktapeSharedZod1,
        "archivation": z.strictObject({
          "enabled": __stacktapeSharedZod38,
          "retentionDays": __stacktapeSharedZod19 }).optional() }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("hosting-bucket"),
      "properties": z.strictObject({
        "uploadDirectoryPath": __stacktapeSharedZod0,
        "build": __stacktapeSharedZod200,
        "dev": __stacktapeSharedZod200,
        "excludeFilesPatterns": __stacktapeSharedZod5,
        "hostingContentType": __stacktapeSharedZod95,
        "customDomains": __stacktapeSharedZod58,
        "disableUrlNormalization": __stacktapeSharedZod11,
        "edgeFunctions": __stacktapeSharedZod56,
        "errorDocument": __stacktapeSharedZod1,
        "indexDocument": __stacktapeSharedZod61,
        "injectEnvironment": __stacktapeSharedZod16,
        "writeDotenvFilesTo": __stacktapeSharedZod1,
        "useFirewall": __stacktapeSharedZod1,
        "fileOptions": __stacktapeSharedZod94,
        "routeRewrites": z.array(z.strictObject({
          "path": __stacktapeSharedZod0,
          "routePrefix": __stacktapeSharedZod1,
          "routeTo": z.union([__stacktapeSharedZod48, __stacktapeSharedZod50, __stacktapeSharedZod52, z.strictObject({
              "type": __stacktapeSharedZod53,
              "properties": z.strictObject({
                "domainName": __stacktapeSharedZod0,
                "protocol": __stacktapeSharedZod37.default("HTTPS"),
                "port": __stacktapeSharedZod19 }) }), __stacktapeSharedZod55]).optional(),
          "cachingOptions": __stacktapeSharedZod46,
          "forwardingOptions": __stacktapeSharedZod47,
          "edgeFunctions": __stacktapeSharedZod56 })).optional() }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod134,
      "properties": z.strictObject({
        "routeSelectionExpression": __stacktapeSharedZod1,
        "customDomains": __stacktapeSharedZod58,
        "logging": z.strictObject({
          "disabled": __stacktapeSharedZod11,
          "retentionDays": __stacktapeSharedZod85,
          "logForwarding": __stacktapeSharedZod90,
          "logClass": __stacktapeSharedZod91 }).optional() }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod122,
      "properties": z.strictObject({
        "capacityMode": z.enum(["ON_DEMAND","PROVISIONED"]).optional().default("ON_DEMAND"),
        "shardCount": __stacktapeSharedZod26,
        "retentionPeriodHours": __stacktapeSharedZod19.default(24),
        "encryption": z.strictObject({
          "enabled": __stacktapeSharedZod38,
          "kmsKeyArn": __stacktapeSharedZod1 }).optional(),
        "enableEnhancedFanOut": __stacktapeSharedZod11 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("kafka-cluster"),
      "properties": z.strictObject({
        "dev": __stacktapeSharedZod193 }).optional() }), z.strictObject({
      "type": z.literal("mongo-db-atlas-cluster"),
      "properties": z.strictObject({
        "diskSizeGB": __stacktapeSharedZod19,
        "clusterTier": z.enum(["M10","M100","M140","M2","M20","M200","M200 Low-CPU (R200)","M200_NVME","M30","M300","M300 Low-CPU (R300)","M40","M40 Low-CPU (R40)","M400","M400 Low-CPU (R400)","M400_NVME","M40_NVME","M5","M50","M50 Low-CPU (R50)","M50_NVME","M60","M60 Low-CPU (R60)","M60_NVME","M700","M700 Low-CPU (R700)","M80","M80 Low-CPU (R80)","M80_NVME"]),
        "version": z.enum(["5.0","6.0","7.0"]).optional().default("7.0"),
        "numShards": __stacktapeSharedZod26,
        "replication": z.strictObject({
          "numAnalyticsNodes": __stacktapeSharedZod19,
          "numElectableNodes": z.union([__stacktapeSharedZod25, __stacktapeSharedZod81, __stacktapeSharedZod83]).optional().default(3),
          "numReadOnlyNodes": __stacktapeSharedZod19 }).optional(),
        "enableBackups": __stacktapeSharedZod10,
        "enablePointInTimeRecovery": __stacktapeSharedZod10,
        "biConnector": z.strictObject({
          "readPreference": z.enum(["analytics","primary","secondary"]).optional(),
          "enabled": __stacktapeSharedZod38 }).optional(),
        "autoScaling": z.strictObject({
          "minClusterTier": __stacktapeSharedZod201,
          "maxClusterTier": __stacktapeSharedZod201,
          "disableDiskScaling": __stacktapeSharedZod10,
          "disableScaleDown": __stacktapeSharedZod10 }).optional(),
        "adminUserCredentials": z.strictObject({
          "userName": __stacktapeSharedZod0,
          "password": __stacktapeSharedZod0 }).optional() }) }), z.strictObject({
      "type": __stacktapeSharedZod167,
      "properties": z.strictObject({
        "interface": __stacktapeSharedZod32.default("internet"),
        "customDomains": __stacktapeSharedZod35,
        "listeners": z.array(z.strictObject({
          "protocol": __stacktapeSharedZod202,
          "port": __stacktapeSharedZod15,
          "customCertificateArns": __stacktapeSharedZod5,
          "whitelistIps": __stacktapeSharedZod5 })) }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("nextjs-web"),
      "properties": z.strictObject({
        "appDirectory": __stacktapeSharedZod0,
        "serverLambda": z.strictObject({
          "memory": __stacktapeSharedZod153,
          "timeout": __stacktapeSharedZod28,
          "logging": __stacktapeSharedZod144,
          "joinDefaultVpc": __stacktapeSharedZod10,
          "runtime": __stacktapeSharedZod154,
          "reservedConcurrency": __stacktapeSharedZod19 }).optional(),
        "warmServerInstances": __stacktapeSharedZod20,
        "useEdgeLambda": __stacktapeSharedZod11,
        "buildCommand": __stacktapeSharedZod1,
        "dev": z.strictObject({
          "command": __stacktapeSharedZod1.default("next dev") }).optional(),
        "fileOptions": __stacktapeSharedZod94,
        "environment": __stacktapeSharedZod16,
        "releaseCommand": __stacktapeSharedZod141,
        "customDomains": __stacktapeSharedZod58,
        "useFirewall": __stacktapeSharedZod1,
        "streamingEnabled": __stacktapeSharedZod11,
        "cdn": __stacktapeSharedZod157,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("nuxt-web"),
      "properties": __stacktapeSharedZod158,
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("open-search-domain"),
      "properties": z.strictObject({
        "version": z.enum(["1.0","1.1","1.2","1.3","2.11","2.13","2.15","2.17","2.3","2.5","2.7","2.9"]).optional(),
        "clusterConfig": z.strictObject({
          "instanceType": __stacktapeSharedZod0,
          "instanceCount": __stacktapeSharedZod15,
          "dedicatedMasterType": __stacktapeSharedZod1,
          "dedicatedMasterCount": __stacktapeSharedZod19,
          "warmType": __stacktapeSharedZod1,
          "warmCount": __stacktapeSharedZod19,
          "multiAzDisabled": __stacktapeSharedZod11,
          "standbyEnabled": __stacktapeSharedZod11 }).optional(),
        "storage": z.strictObject({
          "size": __stacktapeSharedZod15,
          "iops": __stacktapeSharedZod203,
          "throughput": __stacktapeSharedZod19.default(125) }).optional(),
        "userPool": __stacktapeSharedZod1,
        "logging": z.strictObject({
          "errorLogs": __stacktapeSharedZod204,
          "searchSlowLogs": __stacktapeSharedZod204,
          "indexSlowLogs": __stacktapeSharedZod204 }).optional(),
        "accessibility": z.strictObject({
          "accessibilityMode": z.enum(["internet","scoping-workloads-in-vpc","vpc"]).default("internet") }).optional() }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("private-service"),
      "properties": z.strictObject({
        "port": __stacktapeSharedZod203,
        "protocol": __stacktapeSharedZod166,
        "loadBalancing": z.strictObject({
          "type": z.enum(["application-load-balancer","service-connect"]) }).optional(),
        "packaging": __stacktapeSharedZod170,
        "environment": __stacktapeSharedZod16,
        "secrets": __stacktapeSharedZod165,
        "logging": __stacktapeSharedZod144,
        "resources": __stacktapeSharedZod175,
        "scaling": __stacktapeSharedZod177,
        "internalHealthCheck": __stacktapeSharedZod173,
        "stopTimeout": __stacktapeSharedZod28,
        "enableRemoteSessions": __stacktapeSharedZod11,
        "releaseCommand": __stacktapeSharedZod141,
        "volumeMounts": __stacktapeSharedZod174,
        "sideContainers": __stacktapeSharedZod205,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod11,
        "tracing": __stacktapeSharedZod147,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": __stacktapeSharedZod206,
      "properties": z.strictObject({
        "engine": z.union([z.strictObject({
            "type": z.literal("valkey-serverless"),
            "properties": z.strictObject({
              "version": z.enum(["7","8","9"]).optional(),
              "maxDataGb": __stacktapeSharedZod19,
              "maxEcpuPerSecond": __stacktapeSharedZod19 }).optional() }), z.strictObject({
            "type": z.literal("valkey"),
            "properties": z.strictObject({
              "version": z.enum(["7.2","8.0","8.1","8.2","9.0","9.1"]).optional(),
              "instanceSize": __stacktapeSharedZod207,
              "numReplicaNodes": __stacktapeSharedZod20,
              "enableAutomaticFailover": __stacktapeSharedZod10,
              "enableSharding": __stacktapeSharedZod10,
              "numShards": __stacktapeSharedZod26,
              "port": __stacktapeSharedZod208,
              "logging": z.strictObject({
                "disabled": __stacktapeSharedZod11,
                "format": __stacktapeSharedZod209,
                "retentionDays": __stacktapeSharedZod85,
                "logForwarding": __stacktapeSharedZod90,
                "logClass": __stacktapeSharedZod91 }).optional() }) }), z.strictObject({
            "type": __stacktapeSharedZod206,
            "properties": z.strictObject({
              "version": z.enum(["6.0","6.2","7.0","7.1"]),
              "instanceSize": __stacktapeSharedZod207,
              "numReplicaNodes": __stacktapeSharedZod20,
              "enableAutomaticFailover": __stacktapeSharedZod10,
              "enableSharding": __stacktapeSharedZod10,
              "numShards": __stacktapeSharedZod26,
              "port": __stacktapeSharedZod208,
              "logging": z.strictObject({
                "disabled": __stacktapeSharedZod11,
                "format": __stacktapeSharedZod209.default("json"),
                "retentionDays": __stacktapeSharedZod85,
                "logForwarding": __stacktapeSharedZod90,
                "logClass": __stacktapeSharedZod91 }).optional() }) })]),
        "defaultUserPassword": __stacktapeSharedZod0,
        "accessibility": z.strictObject({
          "accessibilityMode": z.enum(["scoping-workloads-in-vpc","vpc"]).default("vpc") }).optional(),
        "automatedBackupRetentionDays": __stacktapeSharedZod20,
        "dev": __stacktapeSharedZod193 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("remix-web"),
      "properties": __stacktapeSharedZod210,
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("sns-topic"),
      "properties": z.strictObject({
        "smsDisplayName": __stacktapeSharedZod1,
        "fifoEnabled": __stacktapeSharedZod11,
        "contentBasedDeduplication": __stacktapeSharedZod11 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("solidstart-web"),
      "properties": __stacktapeSharedZod158,
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("sqs-queue"),
      "properties": z.strictObject({
        "delayMessagesSecond": __stacktapeSharedZod20,
        "maxMessageSizeBytes": __stacktapeSharedZod19.default(1048576),
        "messageRetentionPeriodSeconds": __stacktapeSharedZod19.default(345600),
        "longPollingSeconds": __stacktapeSharedZod20,
        "visibilityTimeoutSeconds": __stacktapeSharedZod28,
        "fifoEnabled": __stacktapeSharedZod11,
        "fifoHighThroughput": __stacktapeSharedZod10,
        "contentBasedDeduplication": __stacktapeSharedZod10,
        "redrivePolicy": z.strictObject({
          "targetSqsQueueName": __stacktapeSharedZod1,
          "targetSqsQueueArn": __stacktapeSharedZod1,
          "maxReceiveCount": __stacktapeSharedZod15 }).optional(),
        "alarms": z.array(z.strictObject({
          "trigger": z.union([z.strictObject({
              "type": z.literal("sqs-queue-received-messages-count"),
              "properties": z.strictObject({
                "thresholdCount": __stacktapeSharedZod15,
                "comparisonOperator": __stacktapeSharedZod63,
                "statistic": __stacktapeSharedZod62 }) }), z.strictObject({
              "type": z.literal("sqs-queue-not-empty") })]),
          "evaluation": __stacktapeSharedZod67,
          "notificationChannels": __stacktapeSharedZod73,
          "includeInHistory": __stacktapeSharedZod17,
          "description": __stacktapeSharedZod1 })).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5,
        "policyStatements": z.array(z.strictObject({
          "Effect": __stacktapeSharedZod0,
          "Action": __stacktapeSharedZod4,
          "Condition": __stacktapeSharedZod96,
          "Principal": __stacktapeSharedZod6 })).optional(),
        "events": z.array(z.strictObject({
          "type": __stacktapeSharedZod135,
          "properties": z.strictObject({
            "messageGroupId": __stacktapeSharedZod1,
            "eventBusArn": __stacktapeSharedZod1,
            "eventBusName": __stacktapeSharedZod1,
            "useDefaultBus": __stacktapeSharedZod10,
            "eventPattern": __stacktapeSharedZod136,
            "onDeliveryFailure": __stacktapeSharedZod119,
            "input": __stacktapeSharedZod96,
            "inputPath": __stacktapeSharedZod1,
            "inputTransformer": __stacktapeSharedZod127 }) })).optional() }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("state-machine"),
      "properties": z.strictObject({
        "definition": z.object({
          "Comment": __stacktapeSharedZod1,
          "StartAt": __stacktapeSharedZod0,
          "States": z.record(__stacktapeSharedZod0, z.union([z.object({
              "Type": z.literal("Choice"),
              "Next": __stacktapeSharedZod1,
              "End": __stacktapeSharedZod211,
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "Choices": z.array(z.object({
                "Variable": __stacktapeSharedZod1,
                "Next": __stacktapeSharedZod1,
                "And": __stacktapeSharedZod214,
                "Or": __stacktapeSharedZod214,
                "Not": __stacktapeSharedZod96,
                "BooleanEquals": __stacktapeSharedZod10,
                "NumericEquals": __stacktapeSharedZod19,
                "NumericGreaterThan": __stacktapeSharedZod19,
                "NumericGreaterThanEquals": __stacktapeSharedZod19,
                "NumericLessThan": __stacktapeSharedZod19,
                "NumericLessThanEquals": __stacktapeSharedZod19,
                "StringEquals": __stacktapeSharedZod1,
                "StringGreaterThan": __stacktapeSharedZod1,
                "StringGreaterThanEquals": __stacktapeSharedZod1,
                "StringLessThan": __stacktapeSharedZod1,
                "StringLessThanEquals": __stacktapeSharedZod1,
                "TimestampEquals": __stacktapeSharedZod1,
                "TimestampGreaterThan": __stacktapeSharedZod1,
                "TimestampGreaterThanEquals": __stacktapeSharedZod1,
                "TimestampLessThan": __stacktapeSharedZod1,
                "TimestampLessThanEquals": __stacktapeSharedZod1 }).catchall(__stacktapeSharedZod6)),
              "Default": __stacktapeSharedZod1 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Fail"),
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "Cause": __stacktapeSharedZod1,
              "Error": __stacktapeSharedZod1 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Map"),
              "Next": __stacktapeSharedZod1,
              "End": __stacktapeSharedZod211,
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "ResultPath": __stacktapeSharedZod212,
              "ItemsPath": __stacktapeSharedZod212,
              "MaxConcurrency": __stacktapeSharedZod19,
              "Iterator": __stacktapeSharedZod215.optional(),
              "ItemProcessor": z.object({
                "ProcessorConfig": __stacktapeSharedZod8,
                "Comment": __stacktapeSharedZod1,
                "StartAt": __stacktapeSharedZod0,
                "States": __stacktapeSharedZod7 }).catchall(__stacktapeSharedZod6).optional(),
              "Parameters": __stacktapeSharedZod8,
              "Retry": __stacktapeSharedZod216,
              "Catch": __stacktapeSharedZod217 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Parallel"),
              "Next": __stacktapeSharedZod1,
              "End": __stacktapeSharedZod211,
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "ResultPath": __stacktapeSharedZod212,
              "Branches": z.array(__stacktapeSharedZod215),
              "Retry": __stacktapeSharedZod216,
              "Catch": __stacktapeSharedZod217 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Pass"),
              "Next": __stacktapeSharedZod1,
              "End": __stacktapeSharedZod211,
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "ResultPath": __stacktapeSharedZod212,
              "Parameters": __stacktapeSharedZod8,
              "Result": __stacktapeSharedZod96 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Succeed"),
              "Comment": __stacktapeSharedZod1 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Task"),
              "Next": __stacktapeSharedZod1,
              "End": __stacktapeSharedZod211,
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "Resource": z.union([__stacktapeSharedZod7, __stacktapeSharedZod0]),
              "ResultPath": __stacktapeSharedZod212,
              "Retry": __stacktapeSharedZod216,
              "Catch": __stacktapeSharedZod217,
              "TimeoutSeconds": __stacktapeSharedZod19,
              "HeartbeatSeconds": __stacktapeSharedZod19,
              "Parameters": __stacktapeSharedZod8 }).catchall(__stacktapeSharedZod6), z.object({
              "Type": z.literal("Wait"),
              "Next": __stacktapeSharedZod1,
              "End": __stacktapeSharedZod211,
              "Comment": __stacktapeSharedZod1,
              "OutputPath": __stacktapeSharedZod212,
              "InputPath": __stacktapeSharedZod212,
              "Seconds": __stacktapeSharedZod19,
              "Timestamp": __stacktapeSharedZod1,
              "SecondsPath": __stacktapeSharedZod212,
              "TimestampPath": __stacktapeSharedZod212 }).catchall(__stacktapeSharedZod6)])),
          "Version": __stacktapeSharedZod1,
          "TimeoutSeconds": __stacktapeSharedZod19 }).catchall(__stacktapeSharedZod6) }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("sveltekit-web"),
      "properties": __stacktapeSharedZod158,
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("synthetic-test"),
      "properties": z.strictObject({
        "test": z.union([z.strictObject({
            "type": z.literal("browser"),
            "properties": __stacktapeSharedZod218 }), z.strictObject({
            "type": z.literal("api"),
            "properties": __stacktapeSharedZod218 })]),
        "scheduleRate": __stacktapeSharedZod1,
        "timeoutSeconds": __stacktapeSharedZod66,
        "memory": __stacktapeSharedZod153,
        "environment": __stacktapeSharedZod16,
        "retentionDays": __stacktapeSharedZod99,
        "notificationChannels": __stacktapeSharedZod73 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("tanstack-web"),
      "properties": __stacktapeSharedZod210,
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("upstash-redis"),
      "properties": z.strictObject({
        "enableEviction": __stacktapeSharedZod11 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("uptime-check"),
      "properties": z.strictObject({
        "url": __stacktapeSharedZod0,
        "method": z.enum(["GET","HEAD"]).optional(),
        "intervalSeconds": z.union([__stacktapeSharedZod80, __stacktapeSharedZod82]).optional().default(60),
        "timeoutSeconds": __stacktapeSharedZod21,
        "followRedirects": __stacktapeSharedZod17,
        "assertions": z.array(z.union([z.strictObject({
            "type": z.literal("status-code"),
            "properties": z.strictObject({
              "accepted": z.array(__stacktapeSharedZod15) }) }), z.strictObject({
            "type": z.literal("body-contains"),
            "properties": z.strictObject({
              "value": __stacktapeSharedZod0.max(2000) }) })])).optional(),
        "evaluation": z.strictObject({
          "consecutiveFailures": __stacktapeSharedZod219,
          "consecutiveSuccesses": __stacktapeSharedZod219 }).optional(),
        "regions": z.array(__stacktapeSharedZod2).optional(),
        "enabled": __stacktapeSharedZod17,
        "notificationChannels": z.array(z.union([__stacktapeSharedZod68, __stacktapeSharedZod70, __stacktapeSharedZod72])).optional() }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("web-app-firewall"),
      "properties": z.strictObject({
        "scope": z.enum(["cdn","regional"]),
        "defaultAction": z.enum(["Allow","Block"]).optional().default("Allow"),
        "rules": z.array(z.union([z.strictObject({
            "type": z.literal("managed-rule-group"),
            "properties": z.strictObject({
              "vendorName": __stacktapeSharedZod0,
              "excludedRules": __stacktapeSharedZod5,
              "overrideAction": __stacktapeSharedZod220,
              "priority": __stacktapeSharedZod15,
              "name": __stacktapeSharedZod0,
              "disableMetrics": __stacktapeSharedZod11,
              "sampledRequestsEnabled": __stacktapeSharedZod11 }) }), z.strictObject({
            "type": z.literal("custom-rule-group"),
            "properties": z.strictObject({
              "arn": __stacktapeSharedZod0,
              "overrideAction": __stacktapeSharedZod220,
              "priority": __stacktapeSharedZod15,
              "name": __stacktapeSharedZod0,
              "disableMetrics": __stacktapeSharedZod11,
              "sampledRequestsEnabled": __stacktapeSharedZod11 }) }), z.strictObject({
            "type": z.literal("rate-based-rule"),
            "properties": z.strictObject({
              "limit": __stacktapeSharedZod15,
              "aggregateBasedOn": z.enum(["FORWARDED_IP","IP"]).optional(),
              "forwardedIPConfig": z.strictObject({
                "fallbackBehavior": z.enum(["MATCH","NO_MATCH"]),
                "headerName": __stacktapeSharedZod0 }).optional(),
              "action": z.enum(["Allow","Block","Captcha","Challenge","Count"]).optional(),
              "priority": __stacktapeSharedZod15,
              "name": __stacktapeSharedZod0,
              "disableMetrics": __stacktapeSharedZod11,
              "sampledRequestsEnabled": __stacktapeSharedZod11 }) })])).optional(),
        "customResponseBodies": z.record(__stacktapeSharedZod0, z.strictObject({
          "contentType": __stacktapeSharedZod0,
          "content": __stacktapeSharedZod0 })).optional(),
        "captchaImmunityTime": __stacktapeSharedZod86,
        "challengeImmunityTime": __stacktapeSharedZod86,
        "tokenDomains": __stacktapeSharedZod5,
        "disableMetrics": __stacktapeSharedZod11,
        "sampledRequestsEnabled": __stacktapeSharedZod17 }).optional(),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("web-service"),
      "properties": z.strictObject({
        "codeSwap": __stacktapeSharedZod11,
        "port": __stacktapeSharedZod203,
        "cors": z.strictObject({
          "enabled": __stacktapeSharedZod38,
          "allowedOrigins": __stacktapeSharedZod5.default(["*"]),
          "allowedHeaders": __stacktapeSharedZod5,
          "allowedMethods": __stacktapeSharedZod103,
          "allowCredentials": __stacktapeSharedZod10,
          "exposedResponseHeaders": __stacktapeSharedZod5,
          "maxAge": __stacktapeSharedZod19 }).optional(),
        "customDomains": __stacktapeSharedZod58,
        "loadBalancing": z.union([z.strictObject({
            "type": __stacktapeSharedZod49 }), z.strictObject({
            "type": __stacktapeSharedZod31,
            "properties": z.strictObject({
              "healthcheckPath": __stacktapeSharedZod1,
              "healthcheckInterval": __stacktapeSharedZod30,
              "healthcheckTimeout": __stacktapeSharedZod168 }).optional() }), z.strictObject({
            "type": __stacktapeSharedZod167,
            "properties": z.strictObject({
              "healthcheckPath": __stacktapeSharedZod150,
              "healthcheckInterval": __stacktapeSharedZod30,
              "healthcheckTimeout": __stacktapeSharedZod168,
              "healthCheckProtocol": __stacktapeSharedZod169.default("TCP"),
              "healthCheckPort": __stacktapeSharedZod19,
              "ports": z.array(z.strictObject({
                "port": __stacktapeSharedZod15,
                "protocol": __stacktapeSharedZod202.optional().default("TLS"),
                "containerPort": __stacktapeSharedZod19 })) }) })]).optional(),
        "cdn": __stacktapeSharedZod104,
        "alarms": z.array(z.union([__stacktapeSharedZod74, __stacktapeSharedZod106])).optional(),
        "disabledGlobalAlarms": __stacktapeSharedZod5,
        "deployment": __stacktapeSharedZod178,
        "useFirewall": __stacktapeSharedZod1,
        "packaging": __stacktapeSharedZod170,
        "environment": __stacktapeSharedZod16,
        "secrets": __stacktapeSharedZod165,
        "logging": __stacktapeSharedZod144,
        "resources": __stacktapeSharedZod175,
        "scaling": __stacktapeSharedZod177,
        "internalHealthCheck": __stacktapeSharedZod173,
        "stopTimeout": __stacktapeSharedZod28,
        "enableRemoteSessions": __stacktapeSharedZod11,
        "releaseCommand": __stacktapeSharedZod141,
        "volumeMounts": __stacktapeSharedZod174,
        "sideContainers": __stacktapeSharedZod205,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod11,
        "tracing": __stacktapeSharedZod147,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("worker-service"),
      "properties": z.strictObject({
        "packaging": __stacktapeSharedZod170,
        "environment": __stacktapeSharedZod16,
        "secrets": __stacktapeSharedZod165,
        "logging": __stacktapeSharedZod144,
        "resources": __stacktapeSharedZod175,
        "scaling": __stacktapeSharedZod177,
        "internalHealthCheck": __stacktapeSharedZod173,
        "stopTimeout": __stacktapeSharedZod28,
        "enableRemoteSessions": __stacktapeSharedZod11,
        "releaseCommand": __stacktapeSharedZod141,
        "volumeMounts": __stacktapeSharedZod174,
        "sideContainers": __stacktapeSharedZod205,
        "usePrivateSubnetsWithNAT": __stacktapeSharedZod11,
        "tracing": __stacktapeSharedZod147,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("agentcore-runtime"),
      "properties": z.strictObject({
        "packaging": __stacktapeSharedZod170,
        "description": __stacktapeSharedZod1,
        "protocol": z.enum(["A2A","AGUI","HTTP","MCP"]).optional(),
        "environment": __stacktapeSharedZod16,
        "useMemory": __stacktapeSharedZod1,
        "useGateway": __stacktapeSharedZod1,
        "useBrowser": __stacktapeSharedZod1,
        "useCodeInterpreter": __stacktapeSharedZod1,
        "endpoints": z.array(z.union([z.strictObject({
            "name": __stacktapeSharedZod0,
            "description": __stacktapeSharedZod1,
            "runtimeVersion": __stacktapeSharedZod1 }), __stacktapeSharedZod0])).optional(),
        "lifecycle": z.strictObject({
          "maxLifetimeSeconds": __stacktapeSharedZod19,
          "idleTimeoutSeconds": __stacktapeSharedZod19 }).optional(),
        "requestHeaders": __stacktapeSharedZod5,
        "authorizer": __stacktapeSharedZod221.optional(),
        "tags": __stacktapeSharedZod22,
        "connectTo": __stacktapeSharedZod5,
        "iamRoleStatements": __stacktapeSharedZod152 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("agentcore-memory"),
      "properties": z.strictObject({
        "description": __stacktapeSharedZod1,
        "eventRetentionDays": __stacktapeSharedZod28,
        "encryptionKeyArn": __stacktapeSharedZod1,
        "memoryStrategies": __stacktapeSharedZod214,
        "tags": __stacktapeSharedZod22 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("agentcore-gateway"),
      "properties": z.strictObject({
        "description": __stacktapeSharedZod1,
        "authorizer": z.union([z.strictObject({
            "type": z.literal("jwt"),
            "properties": __stacktapeSharedZod221 }), z.strictObject({
            "type": z.literal("none") })]),
        "tools": z.array(z.strictObject({
          "name": __stacktapeSharedZod0,
          "description": __stacktapeSharedZod1,
          "function": __stacktapeSharedZod1,
          "lambdaArn": __stacktapeSharedZod1,
          "toolSchema": z.array(z.strictObject({
            "name": __stacktapeSharedZod0,
            "description": __stacktapeSharedZod1,
            "inputSchema": __stacktapeSharedZod6,
            "outputSchema": __stacktapeSharedZod96 })) })).optional(),
        "instructions": __stacktapeSharedZod1,
        "supportedVersions": __stacktapeSharedZod5,
        "searchType": z.literal("SEMANTIC").optional(),
        "exceptionLevel": z.literal("DEBUG").optional(),
        "tags": __stacktapeSharedZod22 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("agentcore-browser"),
      "properties": z.strictObject({
        "description": __stacktapeSharedZod1,
        "recording": z.strictObject({
          "enabled": __stacktapeSharedZod10,
          "bucketName": __stacktapeSharedZod1,
          "prefix": __stacktapeSharedZod1 }).optional(),
        "tags": __stacktapeSharedZod22 }),
      "overrides": __stacktapeSharedZod75 }), z.strictObject({
      "type": z.literal("agentcore-code-interpreter"),
      "properties": z.strictObject({
        "description": __stacktapeSharedZod1,
        "tags": __stacktapeSharedZod22 }),
      "overrides": __stacktapeSharedZod75 })])),
  "cloudformationResources": z.record(__stacktapeSharedZod0, z.union([z.strictObject({
      "Condition": __stacktapeSharedZod1,
      "CreationPolicy": __stacktapeSharedZod251,
      "DeletionPolicy": __stacktapeSharedZod252,
      "DependsOn": __stacktapeSharedZod253,
      "Metadata": __stacktapeSharedZod8,
      "UpdatePolicy": __stacktapeSharedZod255,
      "UpdateReplacePolicy": __stacktapeSharedZod256,
      "Type": __stacktapeSharedZod0,
      "Properties": z.object({}).catchall(__stacktapeSharedZod6) }), z.strictObject({
      "Condition": __stacktapeSharedZod1,
      "CreationPolicy": __stacktapeSharedZod251,
      "DeletionPolicy": __stacktapeSharedZod252,
      "DependsOn": __stacktapeSharedZod253,
      "Metadata": __stacktapeSharedZod8,
      "UpdatePolicy": __stacktapeSharedZod255,
      "UpdateReplacePolicy": __stacktapeSharedZod256,
      "Type": __stacktapeSharedZod0 })])).optional() })
