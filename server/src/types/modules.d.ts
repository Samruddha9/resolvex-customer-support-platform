declare module "cors" {
  import type { RequestHandler } from "express";
  interface CorsOptions {
    origin?: boolean | string | RegExp | Array<boolean | string | RegExp>;
    credentials?: boolean;
    methods?: string | string[];
    allowedHeaders?: string | string[];
    exposedHeaders?: string | string[];
    maxAge?: number;
    preflightContinue?: boolean;
    optionsSuccessStatus?: number;
  }
  function cors(options?: CorsOptions): RequestHandler;
  export default cors;
}

declare module "cookie-parser" {
  import type { RequestHandler } from "express";
  function cookieParser(secret?: string | string[]): RequestHandler;
  export default cookieParser;
}
