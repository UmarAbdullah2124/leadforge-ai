create schema if not exists auth;
alter role postgres in database leadforge set search_path to auth,public;
