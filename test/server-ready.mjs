import { createInterface } from "node:readline";

export function serverPort(child) {
  return new Promise((resolve, reject) => {
    const output = createInterface({ input: child.stdout });
    const cleanUp = () => {
      output.close();
      child.off("error", onError);
      child.off("exit", onExit);
    };
    const onError = (error) => {
      cleanUp();
      reject(error);
    };
    const onExit = (code, signal) => onError(new Error(`server exited before listening (${code ?? signal})`));
    child.once("error", onError);
    child.once("exit", onExit);
    output.on("line", (line) => {
      const match = /^Palantír: http:\/\/localhost:(\d+) /.exec(line);
      if (match) {
        cleanUp();
        resolve(Number(match[1]));
      }
    });
  });
}
