if(process.send) {
  const timer=setInterval(()=>process.send?.({rssMiB:Math.round(process.memoryUsage().rss/1048576)}),1000);
  timer.unref();
  process.on('disconnect',()=>clearInterval(timer));
}
