import {
  isSSEResponse,
  parseJSONSSEStream,
  parseTextSSEStream,
} from "@lumoralingo/shared";

const sseParser = {
  parseJSONSSEStream,
  parseTextSSEStream,
  isSSEResponse,
};

export { parseJSONSSEStream, parseTextSSEStream, isSSEResponse };
export default sseParser;
