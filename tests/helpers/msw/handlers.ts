import { http, HttpResponse } from "msw";
import { setEnv } from "../mock-env";

setEnv();

export const handlers = [
  http.post("https://opencode.ai/zen/go/v1/chat/completions", () => {
    return HttpResponse.json({
      choices: [
        {
          message: {
            content: "[{\"task\":\"Test\",\"assignee\":\"An\",\"deadline\":\"Chưa rõ\"}]",
          },
        },
      ],
    });
  }),

  http.post("https://accounts.google.com/o/oauth2/v2/auth", () => {
    return HttpResponse.text("oauth-redirect");
  }),
];
