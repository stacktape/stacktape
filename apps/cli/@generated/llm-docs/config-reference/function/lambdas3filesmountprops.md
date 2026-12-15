# LambdaS3FilesMountProps API Reference

Resource type: `function`

## TypeScript definition

```typescript
type LambdaS3FilesMountProps = {
  /** ARN of an existing S3 Files access point. */
  accessPointArn: LambdaS3FilesMountAccessPointArn;
  /** Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/s3data`). */
  mountPath: string;
};

/** Union choices used by the properties above. */
type LambdaS3FilesMountAccessPointArn =
  | "option-1"
  | "option-2";
```

## Property: `accessPointArn`

- Required: yes
- Type: `option-1 | option-2`

ARN of an existing S3 Files access point.

Choices:
- `option-1`
- `option-2`. Properties: `Ref?: unknown`, `Condition?: unknown`, `Fn::And?: unknown`, `Fn::Base64?: unknown`, `Fn::Equals?: unknown`, `Fn::FindInMap?: unknown`, `Fn::GetAtt?: unknown`, `Fn::GetAZs?: unknown`, `Fn::If?: unknown`, `Fn::ImportValue?: unknown`, `Fn::Join?: unknown`, `Fn::Not?: unknown`, `Fn::Or?: unknown`, `Fn::Select?: unknown`, `Fn::Split?: unknown`, `Fn::Sub?: unknown`.

## Property: `mountPath`

- Required: yes
- Type: `string`

Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/s3data`).
