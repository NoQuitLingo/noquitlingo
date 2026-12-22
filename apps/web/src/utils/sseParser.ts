import {
  isSSEResponse,
  parseJSONSSEStream,
  parseTextSSEStream,
} from "@noquitlingo/shared";

const sseParser = {
  parseJSONSSEStream,
  parseTextSSEStream,
  isSSEResponse,
};

export { parseJSONSSEStream, parseTextSSEStream, isSSEResponse };
export default sseParser;
