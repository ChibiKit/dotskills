import { once } from "node:events";

/**
 * 가짜 서버를 빈 포트에 띄우고 주소를 돌려준다. fetch 는 6000·6667 같은 금지 포트를 거부하는데, 동적 포트 범위가 1024 부터인 PC 에서는
 * listen(0) 이 그 포트를 줄 수 있어 다른 포트를 다시 받는다. 확인 요청은 시험의 처리기에 닿지 않는다.
 */
export async function listen(server) {
  for (;;) {
    await once(server.listen(0, "127.0.0.1"), "listening");   // 오류면 던지고, 어느 쪽이든 붙인 리스너를 뗀다
    const url = `http://127.0.0.1:${server.address().port}`;
    // 처리기는 바인딩에 성공한 뒤에만 잠깐 바꾼다. EADDRINUSE 로 던져도 원래 처리기가 남는다.
    const handlers = server.listeners("request");
    server.removeAllListeners("request").on("request", (req, res) => res.end());
    const blocked = await fetch(url).then(() => false, e => /bad port/.test(e?.cause?.message));
    server.removeAllListeners("request");
    for (const handler of handlers) server.on("request", handler);
    if (!blocked) return url;
    await new Promise(resolve => server.close(resolve));
  }
}
