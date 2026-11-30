import Svg, { Circle, Path } from "react-native-svg";

export function SentenceStudyIcon({
  size = 24,
  color = "currentColor",
}: {
  size?: number;
  color?: string;
}) {
  return (
    <Svg
      accessible={false}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Circle cx={10} cy={10} r={7.25} />
      <Path d="m15.2 15.2 6 6M6.9 8.4h6.2m-6.2 3.3h4.2" />
    </Svg>
  );
}
