"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { readTemplates } = require("./build-templates");

const root = path.join(__dirname, "..");
const port = Number(process.argv[2] ?? 8000);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };

const server = http.createServer((request, response) => {
  function send(status, type, data) {
    response.writeHead(status, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" });
    response.end(data);
  }
  if (request.method !== "GET") {
    send(405, "text/plain", "Method not allowed");
    return;
  }
  const pathname = request.url.split("?", 1)[0];
  if (pathname === "/templates/index.json") {
    try {
      send(200, "application/json", JSON.stringify({ templates: readTemplates() }));
    } catch (error) {
      send(422, "application/json", JSON.stringify({ error: error.message }));
    }
    return;
  }

  const file = pathname === "/" ? "index.html" : pathname.slice(1);
  // 只发布应用需要的页面和静态资源，模板 JSON 经索引接口读取。
  if (file !== "index.html" && file !== "templates/catalog.js" &&
      !/^src\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:css|js)$/i.test(file)) {
    send(404, "text/plain", "Not found");
    return;
  }
  fs.readFile(path.join(root, file), (error, content) => {
    if (error) send(404, "text/plain", "Not found");
    else send(200, types[path.extname(file)], content);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`http://127.0.0.1:${server.address().port}/`);
});
