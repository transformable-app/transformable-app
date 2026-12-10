// Runs only with --smoke-test --smoke-apps and an isolated /tmp profile.
module.exports = async function managedUISmoke() {
  const wait = async predicate => {
    for (let i=0;i<100;i++) { const result=predicate(); if(result) return result; await new Promise(resolve=>setTimeout(resolve,50)); }
    throw new Error('Apps UI smoke test timed out.');
  };
  const button = title => [...document.querySelectorAll('button')].find(item=>item.textContent.trim()===title);
  await wait(()=>button('Add local server') && !button('Add local server').disabled);
  button('Add local server').click();
  const dialog=await wait(()=>document.querySelector('form[aria-label="Add local server"]'));
  dialog.querySelector('[name=title]').value='Apps smoke fixture';
  dialog.querySelector('[name=host]').value='smoke.invalid';
  dialog.querySelector('[name=user]').value='root';
  dialog.requestSubmit();
  const host=await wait(()=>button('Apps smoke fixture'));
  host.click();
  const apps=await wait(()=>[...document.querySelectorAll('button.tab')].find(item=>item.textContent.trim()==='Apps'));
  apps.click();
  const sections=await wait(()=>document.querySelectorAll('.managed-accordion').length===5 && [...document.querySelectorAll('.managed-accordion')]);
  if(!sections[0].open || sections.slice(1).some(section=>section.open)) throw new Error('Incorrect initial accordion state.');
  if(!sections[0].querySelector('summary').textContent.includes('Create server')) throw new Error('Create server must be first.');
  const checkbox=label=>[...document.querySelectorAll('.managed-service-choices label')].find(item=>item.textContent.trim()===label)?.querySelector('input');
  checkbox('PHP and Composer').click(); checkbox('MySQL database').click();
  await wait(()=>[...sections[0].querySelectorAll('label')].some(label=>label.textContent.includes('PHP version')));
  if(!sections[0].querySelector('input[autocomplete="new-password"][minlength="16"]')) throw new Error('Database password input missing.');
  sections[2].querySelector('summary').click();
  await wait(()=>sections[2].open);
  return true;
};
