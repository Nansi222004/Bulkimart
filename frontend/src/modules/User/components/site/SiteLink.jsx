import React from 'react';
import { useUser } from '../../context/UserContext';

/** A real link (works for new tabs and search engines) that opens inside the site on a normal click. */
export default function SiteLink({ to, onOpen, children, ...rest }) {
  const { setActiveNav } = useUser();
  const click = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (onOpen) onOpen(); else setActiveNav(to);
  };
  return <a href={to === 'home' ? '/' : `/${to}`} onClick={click} {...rest}>{children}</a>;
}
