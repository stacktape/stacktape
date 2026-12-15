import type { ComponentType, SVGProps } from 'react';
import {
  ArchitectureGroupAWSCloudlogo,
  ArchitectureGroupPrivatesubnet,
  ArchitectureGroupPublicsubnet,
  ArchitectureGroupRegion,
  ArchitectureGroupVirtualprivatecloudVPC
} from 'aws-react-icons';

export type AwsZone = 'account' | 'region' | 'vpc' | 'public' | 'private';

const ICONS: Record<AwsZone, ComponentType<SVGProps<SVGElement> & { size?: number | string }>> = {
  account: ArchitectureGroupAWSCloudlogo,
  region: ArchitectureGroupRegion,
  vpc: ArchitectureGroupVirtualprivatecloudVPC,
  public: ArchitectureGroupPublicsubnet,
  private: ArchitectureGroupPrivatesubnet
};

/** The icon AWS puts in the corner of a group in its own diagrams: an account, a region, a VPC or a kind of subnet. */
export function AwsZoneIcon({ zone, size }: { zone: AwsZone; size: number }) {
  const Icon = ICONS[zone];
  return <Icon aria-hidden="true" className="stp-ui-aws-zone-icon" size={size} />;
}
