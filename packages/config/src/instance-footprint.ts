/**
 * What Stacktape's own EC2 instances bill each month, for the deploy estimate (`@stacktape/pricing`) and
 * `stacktape cost` (`@stacktape/cost`) to price the same way.
 */

/** The root volume of a NAT instance or bastion: the Amazon Linux 2023 AMI's 8 GB of gp3, which the templates keep. */
export const ROOT_VOLUME_GB = 8;

/**
 * The failover check of `ha-ec2`: Stacktape's service function (2048 MB) once a minute. AWS bills its duration, which
 * is not measured: one second a run is an estimate, and its labels say so.
 */
const FAILOVER_CHECK = { runsPerHour: 60, memoryGb: 2, estimatedSeconds: 1 };

/**
 * NAT instances for `ec2` (one zone, no failover) or `ha-ec2` (one per zone): their instance hours, public address
 * hours and root volume size, and for `ha-ec2` the failover check's runs and GB-seconds. Data transfer is not here.
 */
export const natInstancesMonthlyUsage = ({
  type,
  zones,
  hoursPerMonth
}: {
  type: 'ec2' | 'ha-ec2';
  zones: number;
  hoursPerMonth: number;
}) => {
  const runs = type === 'ha-ec2' ? FAILOVER_CHECK.runsPerHour * hoursPerMonth : 0;
  return {
    instanceHours: zones * hoursPerMonth,
    publicIpHours: zones * hoursPerMonth,
    rootVolumeGb: zones * ROOT_VOLUME_GB,
    failoverCheck:
      type === 'ha-ec2'
        ? { runs, gbSeconds: runs * FAILOVER_CHECK.estimatedSeconds * FAILOVER_CHECK.memoryGb }
        : null
  };
};
