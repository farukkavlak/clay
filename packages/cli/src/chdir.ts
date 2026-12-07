/** Before any code of a package runs: providers share one process, so moving it would move every relative path the others read. */
export function refuseChdir(): void {
  process.chdir = () => {
    throw new Error('process.chdir was called, and a package cannot change the directory a command runs in');
  };
}
