/**
 * normalize — 다섯 호스트의 훅 입력을 NormalizedHookEvent 하나로 바꾸고, 답을 호스트의 출력 꼴로 적는 공통 계약의 입구.
 * 설치기는 hook-bridge.mjs 파일 하나만 복사하므로 구현은 그 안에 있다. 저장소 안의 도구와 시험은 여기서 가져다 쓴다.
 */
export { normalizeHookEvent, renderHookAnswer } from "../../hook-bridge.mjs";
