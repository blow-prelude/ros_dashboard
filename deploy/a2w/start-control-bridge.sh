#!/usr/bin/env bash
set -euo pipefail

bridge_package=ros-humble-foxglove-bridge
minimum_version=3.7.0

package_info=$(dpkg-query -W -f='${db:Status-Status} ${Version}\n' "$bridge_package" 2>/dev/null) || package_info=
read -r package_status bridge_version <<< "$package_info"
if [[ "$package_status" != installed || -z "$bridge_version" ]] ||
   ! dpkg --compare-versions "${bridge_version#*:}" ge "$minimum_version"; then
    printf '%s 需要已安装 %s 或以上版本，操作员控制通道未启动。\n' "$bridge_package" "$minimum_version" >&2
    exit 1
fi

config_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec ros2 run foxglove_bridge foxglove_bridge --ros-args \
    -r __node:=a2w_control_bridge --params-file "$config_dir/foxglove-teleop.yaml"
